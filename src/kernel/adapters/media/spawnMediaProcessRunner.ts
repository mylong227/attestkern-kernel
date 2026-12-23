import { spawn } from 'node:child_process';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import { MediaCommandCarrier } from './mediaCommandCarrier.ts';
import type {
MediaProcessOutcome,
MediaProcessRequest,
MediaProcessRunner,
} from './mediaProcessRunner.ts';

/** stderr 保留上限（人类可读的探测信息；超出只影响诊断细节，不影响判定）。 */
const MAX_STDERR_BYTES = 256 * 1024;
/** SIGTERM 后升级 SIGKILL 的宽限窗（毫秒）。 */
const KILL_GRACE_MS = 3000;
export type { MediaChildSpawner } from "./spawnMediaProcessRunner/mediaChildSpawner.ts";
export type { SpawnedMediaChild } from "./spawnMediaProcessRunner/spawnedMediaChild.ts";

import type { MediaChildSpawner } from "./spawnMediaProcessRunner/mediaChildSpawner.ts";

/**
 * 缺省启动实现：真的是 `node:child_process.spawn`，启动参数与本次改造前**逐字一致**
 * （`stdio: ['ignore', 'pipe', 'pipe']` + `windowsHide: true`）。
 *
 * @param command 可执行文件路径（绝对路径或 PATH 中的名字）。
 * @param args 参数数组（**不经 shell**）。
 * @returns 已启动的子进程。
 */
const spawnRealChild: MediaChildSpawner = (command, args, options) =>
  spawn(command, [...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    // CR P2：媒体子进程不再继承完整宿主环境（与 shell 工具同一白名单）。
    env: adapterEnvironment.childProcess(),
    // R5/p24-5：`.cmd`/`.bat` 垫片经 cmd.exe 承载时，argv 由 `ShellInvocation.args` 自行加引号，
    // Node 不得再转义一次（与 shell 工具同一口径）。
    ...(options?.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
  });

/**
 * 基于 `child_process.spawn` 的媒体子进程执行器（生产实现）。
 *
 * ## 三条硬约束（都对应真实事故形态）
 *
 * 1. **绝不静默挂死**：外部二进制在坏输入上可能既不退出也不产出（等待 stdin、
 *    等待一个不存在的设备）。故超时必须**到点强杀**，且计时器**不加 `unref()`**
 *    （本仓既有教训：`unref()` 的等待计时器在事件循环别无句柄时永不触发，
 *    守卫会在最需要它的那一刻静默失效）。
 * 2. **绝不无界累积**：视频抽帧是「往 stdout 倒图片」，一帧几 MB，不设上限时
 *    一条命令就能把进程内存吃光。达到上限即**停止累积**（进程继续跑到 `-frames:v` 或超时），
 *    并置 `truncated` 让调用方知道最后一帧可能不完整。
 * 3. **不用 shell**：`spawn` 走 argv 数组，参数里的正则/引号/反斜杠不会被 shell 二次解释
 *    （本仓的 ffmpeg 滤镜串恰好满是 `,` 与 `'`，走 shell 必炸）。
 *
 * stdin 一律置 `ignore`：ffmpeg 在 stdin 被占用时会读它（`-nostdin` 之外的第二道保险）。
 */
export class SpawnMediaProcessRunner implements MediaProcessRunner {
  /** 子进程启动函数（注入缝）；缺省即真实 `node:child_process.spawn`。 */
  private readonly spawnChild: MediaChildSpawner;

  /**
   * @param spawnChild 子进程启动函数；省略时使用真实 `node:child_process.spawn`。
   */
  public constructor(spawnChild: MediaChildSpawner = spawnRealChild) {
    this.spawnChild = spawnChild;
  }

  /**
   * 执行一条受控子进程。
   *
   * @param request 执行请求。
   * @returns 单次执行结果（不抛异常）。
   */
  public run(request: MediaProcessRequest): Promise<MediaProcessOutcome> {
    return new Promise<MediaProcessOutcome>((resolve) => {
      // R5/p24-4：**已 abort 的信号必须在启动之前生效**。旧实现只在 spawn 之后挂
      // `addEventListener('abort')`：排队等并发槽、探测（-version）之后按 Stop，或在信号
      // 已置位后才调到这里时，ffmpeg 照跑满超时、白占一个并发槽（队列里每个请求都如此，
      // 取消整个回合后仍要继续排完）。这里直接返回 aborted 结果，不起进程。
      if (request.signal?.aborted === true) {
        resolve({
          exitCode: null,
          stdout: Buffer.alloc(0),
          stderr: '',
          timedOut: false,
          aborted: true,
          truncated: false,
          spawnError: undefined,
        });
        return;
      }
      const chunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;
      let killTimer: NodeJS.Timeout | undefined;
      // R5/p24-5：`.cmd`/`.bat` 垫片不能直接 spawn（Windows 上 EINVAL）——经 cmd.exe 承载，
      // 与 shell 工具同源（ShellInvocation 决定解释器与引号形态）。
      const carrier = MediaCommandCarrier.carrierOf(request.command, request.args);
      const child = this.spawnChild(
        carrier.command,
        [...carrier.args],
        carrier.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : undefined,
      );
      // 2026-11-11 审计 P1：SIGTERM 之后必须有 SIGKILL 兜底——ffmpeg 挂在不响应
      // SIGTERM 的状态（坏管道/网络输入）时 promise 永不落定，BoundedMediaProcessRunner
      // 的并发槽永不归还，4 次挂死即整支媒体栈永久死锁。与 ShellProcessRunner 的
      // 「宽限兜底 kill」口径对齐；杀不死时按超时强制结算（槽位必然归还）。
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // 进程已退出：kill 抛错无害
          }
          // 宽限后仍未 close ⇒ 强制结算（结果如实带 timedOut，输出为已收集部分）。
          finish({
            exitCode: null,
            stdout: Buffer.concat(chunks),
            stderr: Buffer.concat(stderrChunks).toString('utf8'),
            timedOut: true,
            truncated,
            spawnError: undefined,
          });
        }, KILL_GRACE_MS);
      }, request.timeoutMs);
      const onAbort = (): void => {
        abortKillTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // 进程已退出：kill 抛错无害
          }
          finish({
            exitCode: null,
            stdout: Buffer.concat(chunks),
            stderr: Buffer.concat(stderrChunks).toString('utf8'),
            timedOut,
            truncated,
            spawnError: undefined,
            aborted: true,
          });
        }, KILL_GRACE_MS);
        // 2026-11-12 审计 P1：取消路径与超时路径同构三段式（SIGTERM → SIGKILL 兜底 →
        // 宽限后强制结算）——旧实现只有一次 SIGTERM，进程挂死时 promise 永不落定，
        // 并发槽永不归还（4 次用户取消挂死 = 整支媒体栈永久死锁，与 2026-11-11 修掉的
        // 超时死锁完全同型，只是换了触发路径）。结果如实带 aborted 标记。
        child.kill();
      };
      let abortKillTimer: NodeJS.Timeout | undefined;
      request.signal?.addEventListener('abort', onAbort, { once: true });
      const finish = (outcome: MediaProcessOutcome): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (killTimer !== undefined) clearTimeout(killTimer);
        if (abortKillTimer !== undefined) clearTimeout(abortKillTimer);
        request.signal?.removeEventListener('abort', onAbort);
        resolve(outcome);
      };
      child.stdout.on('data', (chunk: Buffer) => {
        if (stdoutBytes >= request.maxOutputBytes) {
          truncated = true;
          return;
        }
        const remaining = request.maxOutputBytes - stdoutBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        if (slice.length < chunk.length) {
          truncated = true;
        }
        chunks.push(Buffer.from(slice));
        stdoutBytes += slice.length;
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBytes >= MAX_STDERR_BYTES) {
          return;
        }
        const slice = chunk.subarray(0, MAX_STDERR_BYTES - stderrBytes);
        stderrChunks.push(Buffer.from(slice));
        stderrBytes += slice.length;
      });
      // 未监听 'error' 会让一次 ENOENT 变成**未捕获异常**并炸掉宿主进程（本仓既有教训）。
      child.on('error', (error: Error) => {
        finish({
          exitCode: null,
          stdout: Buffer.concat(chunks),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          timedOut,
          truncated,
          spawnError: error.message,
        });
      });
      child.on('close', (code: number | null) => {
        finish({
          exitCode: code,
          stdout: Buffer.concat(chunks),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          timedOut,
          truncated,
          spawnError: undefined,
        });
      });
    });
  }
}
