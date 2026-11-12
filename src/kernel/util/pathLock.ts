import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { hostname } from 'node:os';

/** 视为「陈旧锁」的年龄上限（毫秒）：跨主机共享目录下 PID 探测无效，只能靠年龄兜底。 */
const STALE_LOCK_MS = 6 * 60 * 60 * 1000;

/** 锁文件内容（自描述，便于人排查「谁占着」）。 */
export interface PathLockInfo {
  /** 持锁进程 id。 */
  readonly pid: number;
  /** 持锁主机名（跨主机时 PID 探测无效，只能靠年龄判定）。 */
  readonly host: string;
  /** 加锁时刻（ISO）。 */
  readonly at: string;
  /** 被锁资源名。 */
  readonly resource: string;
}

/** 锁被存活进程持有（fail-closed 拒绝，不排队）。 */
export class PathLockHeldError extends Error {
  public readonly code = 'PATH_LOCK_HELD';

  /**
   * @param resource 资源名。
   * @param detail 可读细节（持锁者信息）。
   */
  public constructor(resource: string, detail: string) {
    super(`path lock held for ${resource}: ${detail}`);
    this.name = 'PathLockHeldError';
  }
}

/**
 * @beta
 * 任意账本/目录资源的**跨进程互斥锁**（锁文件 = 资源路径 + `.lock`）。
 *
 * 从 `WorkflowRunLock`（graph-runs 运行互斥）提炼的单一实现：`wx` 独占创建、
 * 死者锁接管（同主机 PID 判活 / 跨主机年龄兜底）、只删自己的锁。
 * 2026-11-12 审计分区六：晋升台账（更强不变量）没有跨进程协调，双进程并发 emit
 * 会各自成链并在下次 verify 时互相判死——凡「读-改-写共享账本」一律持本锁。
 *
 * 三条纪律（与 WorkflowRunLock 一致）：
 * 1. 拿不到就拒绝，不排队（fail-closed）；
 * 2. 持锁进程已死 ⇒ 立即接管（崩溃一次不永久锁死）；
 * 3. 只删自己的锁。
 */
export class PathLock {
  /**
   * @param targetPath 被保护的资源路径（账本文件 / 运行目录），锁文件为 `<target>.lock`。
   */
  public constructor(private readonly targetPath: string) {}

  /** 锁文件路径。 */
  public get lockPath(): string {
    return `${this.targetPath}.lock`;
  }

  /**
   * 加锁（失败即抛，不等待）。
   * @returns 本次持有的锁信息。
   * @throws PathLockHeldError 另一存活进程正持有时抛出。
   */
  public acquire(): PathLockInfo {
    const info: PathLockInfo = {
      pid: process.pid,
      host: hostname(),
      at: new Date().toISOString(),
      resource: this.targetPath,
    };
    if (this.tryCreate(info)) {
      return info;
    }
    const holder = this.readHolder();
    if (holder !== undefined && this.isStale(holder)) {
      this.remove();
      if (this.tryCreate(info)) {
        return info;
      }
    }
    throw new PathLockHeldError(
      this.targetPath,
      `pid=${holder?.pid ?? 'unknown'} host=${holder?.host ?? 'unknown'} at=${holder?.at ?? 'unknown'}`,
    );
  }

  /**
   * 释放锁（幂等；只删**本机本进程**自己的锁）。
   *
   * 2026-11-13 二轮审查 P2：release 此前只比 pid——跨主机共享目录上 PID 回收会让
   * 另一台主机的无关进程持有相同 pid，release 会误删**别人的活锁**；host 一并比对。
   * @returns 无返回值。
   */
  public release(): void {
    const holder = this.readHolder();
    if (holder !== undefined && (holder.pid !== process.pid || holder.host !== hostname())) {
      return; // 已被他人（或他机同名 pid）接管：不越权删除。
    }
    this.remove();
  }

  /**
   * 资源当前是否被存活进程持有（只读探测，不加锁）。
   * @returns 被存活进程持有为 true。
   */
  public isHeld(): boolean {
    const holder = this.readHolder();
    return holder !== undefined && !this.isStale(holder);
  }

  /**
   * 独占创建锁文件（`wx` 语义：已存在即失败）。
   * @param info 锁信息。
   * @returns 创建成功为 true；已被占用为 false。
   */
  private tryCreate(info: PathLockInfo): boolean {
    const dir = dirname(this.lockPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    let fd: number | undefined;
    try {
      fd = openSync(this.lockPath, 'wx');
      writeSync(fd, `${JSON.stringify(info)}\n`);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        return false;
      }
      throw error; // 磁盘/权限问题必须暴露，不能当成「被占用」静默吞掉。
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
      }
    }
  }

  /**
   * 读取当前锁信息（无锁或内容不可解析时返回 undefined 形态的哨兵）。
   * @returns 锁信息或 undefined（半截写入视为 1970 哨兵，交由年龄判定接管）。
   */
  private readHolder(): PathLockInfo | undefined {
    const path = this.lockPath;
    if (!existsSync(path)) {
      return undefined;
    }
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as PathLockInfo;
    } catch {
      return { pid: -1, host: 'unknown', at: new Date(0).toISOString(), resource: this.targetPath };
    }
  }

  /**
   * 判定锁是否陈旧（持锁进程已死，或超过年龄上限）。
   * @param holder 锁信息。
   * @returns 陈旧为 true。
   */
  private isStale(holder: PathLockInfo): boolean {
    try {
      if (Date.now() - statSync(this.lockPath).mtimeMs > STALE_LOCK_MS) {
        return true;
      }
    } catch {
      return true; // 文件已消失（竞态）：视为陈旧，让调用方重试创建。
    }
    // 2026-11-13 二轮审查 P2：半截写入（持锁进程死在 openSync(wx) 与 writeSync 之间）的
    // 哨兵（pid=-1）此前要等满 6h 年龄上限才能接管——违背「崩溃一次不永久锁死」。
    // 空文件/不可解析内容不可能属于活写者：立即判定陈旧。
    if (holder.pid <= 0) {
      return true;
    }
    // 只有同主机才能用 PID 判活：跨主机时 PID 无意义（可能是完全无关的进程）。
    if (holder.host !== hostname()) {
      return false;
    }
    return !PathLock.isAlive(holder.pid);
  }

  /**
   * 删除锁文件（不存在时忽略）。
   * @returns 无返回值。
   */
  private remove(): void {
    try {
      unlinkSync(this.lockPath);
    } catch {
      // 已不存在（或并发删除）：幂等，忽略。
    }
  }

  /**
   * 进程是否存活（同主机 PID 探测）。`EPERM` 视为存活；`ESRCH` ⇒ 已死。
   * @param pid 进程 id。
   * @returns 存活为 true。
   */
  private static isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  }
}
