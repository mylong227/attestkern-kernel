/**
 * 验证命令执行器（长时程协议与长任务评测共用，2026-10-24）。
 *
 * 为什么单独成一个类：`LongHorizonProtocol.verify()`（上下文层）与 `LongTaskVerify`（评测层）
 * 都要「在受控预算内跑一条用户/任务声明的验证命令，并拿到退出码 / 输出 / 是否超时」。两处若各写
 * 一份 spawn 逻辑，超时语义（是否真的杀进程、是否等 close）必然漂移 —— 判据会因此给出不同结论。
 *
 * 取向：
 *  - **不抛异常**：spawn 失败（工具链缺失）也回 `ran:false`，由调用方决定 fail-open 还是 fail-closed；
 *  - **有界**：超时即终止进程树（POSIX 杀进程组、Windows 用 `taskkill /T`），输出按字节上限截断；
 *  - **零第三方依赖**：只用 node 内置模块。
 */

import type { LaunchProcess } from './asyncChildProcess/launchProcess.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { AsyncChildProcess } from './asyncChildProcess.ts';
import type { VerifyCommandOutcome } from "./verifyCommandRunner/verifyCommandOutcome.ts";
export type { VerifyCommandOutcome } from "./verifyCommandRunner/verifyCommandOutcome.ts";

import type { OutputState } from "./verifyCommandRunner/outputState.ts";

/**
 * 受控验证命令执行器（无状态，可复用）。
 */
export class VerifyCommandRunner {
  public constructor(
    private readonly processes: AsyncChildProcess = new AsyncChildProcess(),
    private readonly host: Pick<NodeJS.Process, 'platform' | 'kill'> = process,
    private readonly timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'> = globalThis,
  ) {}

  /** 缺省超时（毫秒）：验证命令不该把回合挂住。 */
  public static readonly DEFAULT_TIMEOUT_MS = 120_000;
  /** 缺省输出上限（字节）：验证只需要失败摘要，不需要全量日志。 */
  public static readonly DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
  /** 杀树等待上界（毫秒）：taskkill 自身挂住时不把「超时返回」变成永不返回。 */
  public static readonly TERMINATE_GRACE_MS = 5_000;

  /**
   * 在受控预算内执行一条命令。
   *
   * @param command 命令文本（调用方负责来源校验；本类只执行）。
   * @param cwd 工作目录（仓库根）。
   * @param timeoutMs 超时（毫秒；<=0 时用缺省值）。
   * @param maxOutputBytes 合并输出上限（字节；<=0 时用缺省值）。
   * @returns 执行结果（含退出码 / 输出 / 是否超时 / 是否真的跑起来）。
   */
  public async run(
    command: string,
    cwd: string,
    timeoutMs = VerifyCommandRunner.DEFAULT_TIMEOUT_MS,
    maxOutputBytes = VerifyCommandRunner.DEFAULT_MAX_OUTPUT_BYTES,
    args?: readonly string[] | undefined,
  ): Promise<VerifyCommandOutcome> {
    const budget =
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : VerifyCommandRunner.DEFAULT_TIMEOUT_MS;
    const cap =
      Number.isFinite(maxOutputBytes) && maxOutputBytes > 0
        ? maxOutputBytes
        : VerifyCommandRunner.DEFAULT_MAX_OUTPUT_BYTES;
    const state: OutputState = { chunks: [], bytes: 0, truncated: false };
    return new Promise<VerifyCommandOutcome>((resolve) => {
      let child: ReturnType<LaunchProcess>;
      try {
        child = this.processes.start(command, args ?? [], {
          cwd,
          env: adapterEnvironment.childProcess(),
          shell: args === undefined,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: this.host.platform !== 'win32',
        });
      } catch (error) {
        resolve(VerifyCommandRunner.notRun(error));
        return;
      }
      let settled = false;
      // 2026-12-12 CR5：定时器一触发就置位。杀树改成异步 `await` 后，被杀的 `cmd.exe` 会先发
      // `close`（winner-takes-all 的 `finish` 会被它抢先），若不看这个标记，超时会被归因成
      // 「普通非零退出」——下游据此让模型去追一个不存在的测试失败。
      let deadlineFired = false;
      const timeoutMessage = (): string => `验证命令超时（${String(budget)}ms）`;
      // 用容器持有定时器：`finish` 与超时回调互相引用，容器让「先定义后赋值」不必用可重赋值的 let。
      const deadline: { handle?: ReturnType<typeof setTimeout> } = {};
      const finish = (exitCode: number | null, timedOut: boolean, error?: string): void => {
        if (settled) return;
        settled = true;
        if (deadline.handle !== undefined) this.timers.clearTimeout(deadline.handle);
        child.stdout?.destroy();
        child.stderr?.destroy();
        const output = Buffer.concat(state.chunks).toString('utf8');
        resolve({
          ran: true,
          ok: exitCode === 0 && !timedOut,
          exitCode,
          output,
          timedOut,
          truncated: state.truncated,
          error,
        });
      };
      this.collect(child.stdout, state, cap);
      this.collect(child.stderr, state, cap);
      deadline.handle = this.timers.setTimeout(() => {
        // 2026-12-12 CR4：杀树必须**等它完成**再报 timedOut。Windows 分支此前用同步
        // `spawnSync('taskkill')`（本运行时硬拦 ⇒ EBUSY）并静默退化为 `child.kill()` 单进程语义，
        // 而 `shell:true` 的直接子进程只是 cmd.exe，npm/node 树仍在写工作区，返回值却说已终止。
        deadlineFired = true;
        void this.terminate(child).finally(() => {
          finish(null, true, timeoutMessage());
        });
      }, budget);
      child.on('error', (error: Error) => {
        finish(null, deadlineFired, deadlineFired ? timeoutMessage() : error.message);
      });
      child.on('close', (code: number | null) => {
        // 超时窗口内被杀进程先发 close：保留「超时」归因（exitCode 如实给出）。
        finish(code, deadlineFired, deadlineFired ? timeoutMessage() : undefined);
      });
    });
  }

  /**
   * 收集一路输出，超限即停止累积（不杀进程：验证命令的失败摘要够用）。
   * @param stream 子进程输出流（可能为 null）。
   * @param state 合并累积状态。
   * @param cap 合并字节上限。
   * @returns 无返回值。
   */
  private collect(
    stream: NodeJS.ReadableStream | null,
    state: OutputState,
    cap: number,
  ): void {
    if (stream === null || stream === undefined) return;
    stream.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      if (state.bytes + buffer.length > cap) {
        const room = Math.max(0, cap - state.bytes);
        if (room > 0) state.chunks.push(buffer.subarray(0, room));
        state.bytes = cap;
        state.truncated = true;
        return;
      }
      state.chunks.push(buffer);
      state.bytes += buffer.length;
    });
  }

  /**
   * 终止进程树：POSIX 杀进程组（spawn 时已 detached），Windows 用 `taskkill /T /F`。
   *
   * 2026-12-12 CR4：Windows 分支改用异步 `AsyncChildProcess` 并 **await**——
   * 同步 child_process 在本运行时被硬拦（EBUSY），旧实现的 catch 把这条失败静默降级成
   * 只杀直接子进程（cmd.exe），孙进程（npm/node）继续跑；调用方却在同一刻拿到 `timedOut:true`。
   * @param child 子进程句柄。
   * @returns 杀树动作完成（尽力而为，不抛）。
   */
  private async terminate(child: ReturnType<LaunchProcess>): Promise<void> {
    const pid = child.pid;
    if (pid === undefined) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已经退出 */
      }
      return;
    }
    if (this.host.platform === 'win32') {
      try {
        // 2026-12-12 CR5：等 taskkill 退出，但**有上界**——taskkill 自身可能挂住，
        // 不能让它把「超时返回」变成永不返回（调用方是长任务评测的判定腿）。
        await this.terminateWindows(pid);
      } catch {
        /* taskkill 不可用时退化为只杀直接子进程 */
      }
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已经退出 */
      }
      return;
    }
    try {
      this.host.kill(-pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已经退出 */
      }
    }
  }

  /** Windows 终止命令有等待上限，命令先退出时立即释放定时器。 */
  private async terminateWindows(pid: number): Promise<void> {
    const stop = this.processes.spawnSyncAsync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      maxBufferBytes: 64 * 1024,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = this.timers.setTimeout(resolve, VerifyCommandRunner.TERMINATE_GRACE_MS);
      timer.unref?.();
    });
    try {
      await Promise.race([stop, deadline]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /**
   * 把 spawn 同步异常包装成 `ran:false` 结果。
   * @param error 捕获到的异常。
   * @returns 未执行结果。
   */
  private static notRun(error: unknown): VerifyCommandOutcome {
    return {
      ran: false,
      ok: false,
      exitCode: null,
      output: '',
      timedOut: false,
      truncated: false,
      error: ErrorMessage.of(error),
    };
  }
}
