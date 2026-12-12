import {
closeSync,
existsSync,
linkSync,
mkdirSync,
openSync,
readFileSync,
renameSync,
statSync,
unlinkSync,
writeSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { log } from './logger.ts';
import type { PathLockInfo } from "./pathLock/pathLockInfo.ts";

/** 视为「陈旧锁」的年龄上限（毫秒）：跨主机共享目录下 PID 探测无效，只能靠年龄兜底。 */
const STALE_LOCK_MS = 6 * 60 * 60 * 1000;
export { PathLockHeldError } from "./pathLock/pathLockHeldError.ts";
export type { PathLockInfo } from "./pathLock/pathLockInfo.ts";

import { PathLockHeldError } from "./pathLock/pathLockHeldError.ts";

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
    if (holder !== undefined && this.isStale(holder) && this.claimStale(holder)) {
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
      // 写失败会留下空/半截锁文件：清掉再抛，避免磁盘长期驻留陈旧锁。
      try {
        if (fd !== undefined) {
          closeSync(fd);
          fd = undefined;
        }
        unlinkSync(this.lockPath);
      } catch {
        /* 清理失败不掩盖原始错误。 */
      }
      throw error; // 磁盘/权限问题必须暴露，不能当成「被占用」静默吞掉。
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
      }
    }
  }

  /**
   * 接管陈旧锁：用 `rename` 抢占（整个文件系统里只有一个进程能把它挪走），
   * 再核对挪走的确实是刚才读到的那把锁，而不是别人刚建的新锁。
   *
   * 2026-12-12 CR3：旧实现 `readHolder → isStale → unlink` 是无校验的 check-then-act。
   * 两个进程同时判陈旧时，后到者的 unlink 会删掉先到者**刚建好的活锁**，
   * 随后两者都 `tryCreate` 成功 ⇒ 双持锁并发写共享账本（正是本锁要防的分叉）。
   * `rename` 让「谁挪走」成为唯一裁决点；挪走后内容不符则原样放回并放弃接管。
   * @param expected 读到的陈旧持有者信息。
   * @returns 确认已挪走陈旧锁（调用方可以创建新锁）时为 true。
   */
  private claimStale(expected: PathLockInfo): boolean {
    const claimed = `${this.lockPath}.stale-${String(process.pid)}-${randomUUID()}`;
    try {
      renameSync(this.lockPath, claimed);
    } catch {
      return false; // 已被别的进程挪走或删除：本次不接管。
    }
    const moved = PathLock.holderOf(claimed, this.targetPath);
    if (!PathLock.sameHolder(moved, expected)) {
      // 挪走的是别人刚建的新锁：放回原位并放弃，绝不吞掉活锁。
      PathLock.restoreClaim(claimed, this.lockPath);
      return false;
    }
    try {
      unlinkSync(claimed);
    } catch {
      /* 删除失败不影响「陈旧锁已挪走」的结论。 */
    }
    return true;
  }

  /**
   * 把误挪走的锁放回原位——**绝不覆盖**原位已有的活锁。
   *
   * 2026-12-12 CR4：旧实现直接 `rename(claimed, lockPath)`。POSIX 的 rename 会**静默覆盖**
   * 目标：只要第三方在我们挪走旧锁之后、放回之前新建了活锁，放回就把那把活锁删掉——
   * CR3 刚修掉的「双持锁」换了个形态又回来了（接管窗口的 check-then-act 未被消除）。
   * 现在用 `link`（目标已存在即失败、不覆盖）建立硬链接再删 claim：
   *  - 原位已有锁 ⇒ 保留 claim 路径并告警（不删他人的锁，也不假装恢复成功）；
   *  - link 失败（权限/文件系统不支持）⇒ 同样保留 claim 并告警，留证据待人工处置。
   *
   * @param claimed 被挪走的锁文件路径。
   * @param lockPath 原锁文件路径。
   * @returns 无返回值。
   */
  private static restoreClaim(claimed: string, lockPath: string): void {
    if (existsSync(lockPath)) {
      log.warn('pathlock.claim.restore_conflict', {
        claimed,
        lockPath,
        note: '原位已有新锁：保留 claim 文件，不覆盖他人的活锁',
      });
      return;
    }
    try {
      linkSync(claimed, lockPath);
      unlinkSync(claimed);
    } catch (error) {
      log.warn('pathlock.claim.restore_failed', {
        claimed,
        lockPath,
        error: String(error),
        note: '放回失败：保留 claim 文件（不删他人锁；需人工核对后清理）',
      });
    }
  }

  /**
   * 两份锁信息是否指同一次持锁（pid + host + 时刻三元组；时刻是本进程写下的 ISO 串）。
   * @param a 其一。
   * @param b 其二。
   * @returns 完全相同为 true。
   */
  private static sameHolder(a: PathLockInfo | undefined, b: PathLockInfo): boolean {
    return a !== undefined && a.pid === b.pid && a.host === b.host && a.at === b.at;
  }

  /**
   * 读取任意路径的锁信息（与 {@link readHolder} 同口径的容错：不可解析按空哨兵）。
   * @param path 锁文件路径。
   * @param resource 资源标识（仅用于哨兵的 `resource` 字段）。
   * @returns 锁信息；文件不存在时 undefined。
   */
  private static holderOf(path: string, resource: string): PathLockInfo | undefined {
    if (!existsSync(path)) return undefined;
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as PathLockInfo;
    } catch {
      return { pid: -1, host: 'unknown', at: new Date(0).toISOString(), resource };
    }
  }

  /**
   * 读取当前锁信息（无锁或内容不可解析时返回 undefined 形态的哨兵）。
   * @returns 锁信息或 undefined（半截写入视为 1970 哨兵，交由年龄判定接管）。
   */
  private readHolder(): PathLockInfo | undefined {
    return PathLock.holderOf(this.lockPath, this.targetPath);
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
