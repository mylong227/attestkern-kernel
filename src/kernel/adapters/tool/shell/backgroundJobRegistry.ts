/**
 * 后台作业注册表（P2-⑫）：把长时命令从「单发 + 30s 顶」里解放出来。
 *
 * 为什么需要：`shell` 是**同步等待**模型——跑一次全量测试/安装依赖要几分钟，
 * 前台等待既烧上下文也容易被超时误杀。后台作业把命令的**生命周期与工具调用解耦**：
 * 立刻返回作业 id，之后用 `shell_job` 按需取输出。
 *
 * 实现要点：
 * - `detached: true` + `unref()` ⇒ 子进程不随宿主退出而终止（这正是「长时」的意义）；
 * - stdout/stderr 直接重定向到 `<workdir>/.attestkern/jobs/<id>.log`（无内存累积，
 *   输出多大都不会撑爆进程内存）；
 * - 退出码靠 `exit` 事件尽力记录 —— 宿主若先退出就观察不到，此时 `status` 显示 `running`，
 *   调用方以**日志内容**为准（本仓不假装知道未知的事）。
 */

import { spawn } from 'node:child_process';
import { closeSync, fstatSync, mkdirSync, openSync, readSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { log } from '../../../util/logger.ts';
import type { BackgroundJob } from "./backgroundJobRegistry/backgroundJob.ts";
import { ProcessTreeKiller } from './processTreeKiller.ts';
import { ShellInvocation } from './shellInvocation.ts';
import { ShellProcessRunner } from './shellProcessRunner.ts';
export type { BackgroundJob } from "./backgroundJobRegistry/backgroundJob.ts";

import type { MutableJob } from "./backgroundJobRegistry/mutableJob.ts";
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';

/**
 * 后台作业注册表（进程内）。
 */
export class BackgroundJobRegistry {
  /** 同时保留的作业上限（超出时淘汰最早的**已结束**作业）。 */
  public static readonly MAX_JOBS = 20;

  /** 日志文件所在目录（`.attestkern/jobs`，已在 .gitignore 内）。 */
  private readonly logDir: string;
  /** 全部作业（保持插入顺序，便于按时间淘汰）。 */
  private readonly jobs = new Map<string, MutableJob>();
  /** 自增序号（作业 id 后缀）。 */
  private seq = 0;

  /**
   * @param workRoot 工作区根（日志落在其下 `.attestkern/jobs/`）。
   */
  public constructor(private readonly workRoot: string) {
    this.logDir = join(workRoot, '.attestkern', 'jobs');
  }

  /**
   * 启动一个后台作业。
   *
   * 2026-12-12 CR3：`cwd` 必须能按**调用方会话**覆盖装配期根。注册表是装配期单例
   * （`seed.workspaceRoot`），而子代理复用同一实例却有自己的 `context.workspaceRoot`；
   * 不收 cwd 会让子代理的 `shell{background:true}` 在主工作区执行——改动既不进隔离树，
   * 也不被工作区账本采集（与「同一相对路径在不同工具下指向不同树」同型）。
   * @param command 命令文本（调用方已完成策略裁决）。
   * @param env 子进程环境变量。
   * @param cwd 工作目录（缺省回落装配期根）。
   * @returns 新作业的不可变快照。
   * @throws 作业数已达上限且无已结束作业可淘汰时抛错。
   */
  public start(command: string, env: NodeJS.ProcessEnv, cwd?: string): BackgroundJob {
    this.evictIfNeeded();
    mkdirSync(this.logDir, { recursive: true });
    this.seq += 1;
    const id = `bg-${String(this.seq)}`;
    const logFile = join(this.logDir, `${id}.log`);
    const fd = openSync(logFile, 'a');
    let pid: number | undefined;
    try {
      const shell = ShellInvocation.path();
      const child = spawn(shell, ShellInvocation.args(shell, command), {
        cwd: cwd !== undefined && cwd !== '' ? cwd : this.workRoot,
        env,
        detached: true,
        // 受限令牌沙箱下 `CREATE_NO_WINDOW` 子进程会死在 DLL 初始化（0xC0000142，见
        // `ShellProcessRunner.isDllInitFailure`）。前台执行器学到该事实后这里一并改口径——
        // 后台作业是脱离父进程跑的，等不到「重试一次」的机会，只能一次就起对。
        windowsHide: !ShellProcessRunner.needsConsoleInheritance(),
        // 与前台同一口径：cmd 形态的命令串自带引号，须原样传递（审计 §1.9）。
        windowsVerbatimArguments: ShellInvocation.needsVerbatimArgs(shell),
        stdio: ['ignore', fd, fd],
      });
      pid = child.pid;
      const job: MutableJob = {
        id,
        pid,
        command,
        logFile,
        startedAt: Date.now(),
        status: 'running',
        exitCode: null,
      };
      this.jobs.set(id, job);
      child.on('exit', (code: number | null) => {
        if (job.status === 'running') {
          job.status = 'exited';
          job.exitCode = code;
        }
      });
      // spawn 失败（ENOENT/EACCES）会以 'error' 事件抛出；无监听时在 detached 子进程上就是
      // unhandled 'error' ⇒ 进程直接死（2026-09-26 审计 X7）。
      child.on('error', (error: Error) => {
        log.warn('shell.bgjob.spawnFailed', { id, error: error.message });
        job.status = 'exited';
        job.exitCode = -1;
      });
      // detached + unref：父进程退出不带走子进程（「长时命令」的本义）。
      child.unref();
      return BackgroundJobRegistry.snapshot(job);
    } finally {
      closeSync(fd);
    }
  }

  /**
   * 读取作业日志的**尾部**若干字节。
   *
   * @param id 作业 id。
   * @param maxBytes 最多返回的字节数（≤0 时取 1）。
   * @returns 日志尾部文本；作业不存在时返回 `undefined`；日志尚未产生时返回空串。
   */
  public output(id: string, maxBytes: number): string | undefined {
    const job = this.jobs.get(id);
    if (job === undefined) {
      return undefined;
    }
    const cap = maxBytes > 0 ? Math.floor(maxBytes) : 1;
    const fd = openSync(job.logFile, 'r');
    try {
      const size = fstatSync(fd).size;
      const length = Math.min(size, cap);
      if (length <= 0) {
        return '';
      }
      // 多读最多 3 字节再把起点对齐到 UTF-8 **首字节**（2026-09-26 审计 S17）：日志按字节尾部
      // 截取时起点常常落在多字节字符中间，直接 toString('utf8') 会在模型可见输出开头插入 U+FFFD
      // （静默损坏）。UTF-8 续字节形如 10xxxxxx，故向右跳过它们即得合法起点。
      const readLength = Math.min(size, length + 3);
      const buffer = Buffer.alloc(readLength);
      readSync(fd, buffer, 0, readLength, size - readLength);
      let start = readLength - length;
      while (start < readLength && ((buffer[start] as number) & 0xc0) === 0x80) {
        start += 1;
      }
      if (start >= readLength && size > readLength) {
        // 窗口内全是续字节（窗口小于一个多字节字符）：向左多读最多 4 字节，保证至少返回一个完整字符，
        // 而不是静默空串（模型会把「空输出」读成「作业没输出」）。
        const extended = Math.min(size, readLength + 4);
        const wider = Buffer.alloc(extended);
        readSync(fd, wider, 0, extended, size - extended);
        let from = extended - length;
        while (from < extended && ((wider[from] as number) & 0xc0) === 0x80) {
          from += 1;
        }
        return wider.subarray(from).toString('utf8');
      }
      return buffer.subarray(start).toString('utf8');
    } catch {
      return '';
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
    } finally {
      closeSync(fd);
    }
  }

  /**
   * 取单个作业的状态快照。
   *
   * @param id 作业 id。
   * @returns 作业快照；不存在时返回 `undefined`。
   */
  public status(id: string): BackgroundJob | undefined {
    const job = this.jobs.get(id);
    return job === undefined ? undefined : BackgroundJobRegistry.snapshot(job);
  }

  /**
   * 终止作业（**整棵进程树**：Windows `taskkill /T /F`，POSIX 组杀）。
   *
   * 语义修正（2026-09-26 审计 S17）：旧实现 `process.kill(pid,'SIGTERM')` 在 Windows 上只终结
   * shell 外壳，真正的载荷树继续跑——而状态已被置为 `killed`，等于谎报。
   *
   * @param id 作业 id。
   * @returns 找到运行中的作业并发出终止信号时为 true；不存在、pid 未知或已结束时为 false。
   */
  public kill(id: string): boolean {
    const job = this.jobs.get(id);
    // 已结束的作业不得再声称「已 kill」（2026-12-11 CR：状态翻转会让模型误判进程仍在跑）。
    if (job === undefined || job.pid === undefined || job.status !== 'running') {
      return false;
    }
    ProcessTreeKiller.killPid(job.pid);
    job.status = 'killed';
    return true;
  }

  /**
   * 列出全部作业（按启动顺序）。
   *
   * @returns 作业快照列表。
   */
  public list(): readonly BackgroundJob[] {
    return [...this.jobs.values()].map((job) => BackgroundJobRegistry.snapshot(job));
  }

  /**
   * 淘汰最早的**已结束**作业以腾出容量。
   *
   * @returns 无返回值。
   * @throws 无已结束作业可淘汰且已满时抛错。
   */
  private evictIfNeeded(): void {
    if (this.jobs.size < BackgroundJobRegistry.MAX_JOBS) {
      return;
    }
    for (const [id, job] of this.jobs) {
      if (job.status !== 'running') {
        this.jobs.delete(id);
        // 日志文件必须随条目一起回收（2026-12-11 CR）：只删 Map 条目会让
        // `.attestkern/jobs/*.log` 在长驻 serve 进程里无界增长。
        try {
          unlinkSync(job.logFile);
        } catch (error) {
          log.warn('shell.bgjob.logDeleteFailed', { id, error: String(error) });
        }
        return;
      }
    }
    throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
      `后台作业数已达上限 ${String(BackgroundJobRegistry.MAX_JOBS)}，且无已结束作业可回收。` +
        `请先 kill 或等待现有作业结束。`,
    );
  }

  /**
   * 生成不可变快照（对外不暴露内部可变记录）。
   *
   * @param job 内部记录。
   * @returns 不可变快照。
   */
  private static snapshot(job: MutableJob): BackgroundJob {
    return {
      id: job.id,
      pid: job.pid,
      command: job.command,
      logFile: job.logFile,
      startedAt: job.startedAt,
      status: job.status,
      exitCode: job.exitCode,
    };
  }
}
