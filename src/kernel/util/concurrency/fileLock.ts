// **跨进程租约锁**：给「读—改—写」这类不能交错的小文件操作一个互斥区，并按商用做法处理
// 「持有者崩了」「锁被抢走」这两件必然会发生的事。
// ## 为什么不是「mkdir 一下就完事」（调研结论）
// 参考实现里的成熟做法是 **lockfile + mtime/租约 + 心跳 + 被抢占回调**（proper-lockfile 系列，
// 见 https://git.dei.uc.pt/pcaseiro/ES-team-zig/.../proper-lockfile/README.md ）：
// 单纯 `mkdir` 只在「拿到锁」这一半是对的，另外两半必须显式处理：
// 1. **持有者崩溃** ⇒ 锁必须能过期被接管，否则后续写入永久卡死（proper-lockfile 用 mtime + 周期性
//    update 心跳，过期即视为陈旧）；
// 2. **锁被别人抢走后自己还在写** ⇒ 必须能察觉并**放弃写入**，否则两个进程同时写同一份文件。
//    这正是「省掉 onCompromised ⇒ 被偷锁后从 fs 回调里抛错把进程打死」那个已知坑
//    （见 https://github.com/PrimeIntellect-ai/prime-agent/discussions/1556 ）。
// ## 本实现的口径（三条不变量）
// - **原子获取**：`mkdir` 失败即已被占用（Windows/POSIX 都保证原子）；
// - **接管也是原子的**：接管不直接删锁再建（那会让**两个**接管者同时成功），而是
//   `rename(lockDir → lockDir.stale.<pid>)`（原子，只有一个赢家）再 `mkdir`；
// - **fencing token**：每次获取把 `token` 自增并写进 `owner.json`；临界区里写盘前调 `guard()`
//   核对「磁盘上的 token 还是不是我的」——**不是就抛 `LockCompromisedError` 并放弃写入**
//   （宁可这次改动不落地，也不覆盖别人的写入）。
// 纯 fs、无第三方依赖；同步 API（调用方是同步的读—改—写）。可单测（见 tests/unit/fileLock.test.ts）。
import {
existsSync,
mkdirSync,
readFileSync,
renameSync,
rmSync,
statSync,
writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import type { FileLockOptions } from "./fileLock/fileLockOptions.ts";
import type { FileLockOwner } from "./fileLock/fileLockOwner.ts";
import { LockCompromisedError } from './lockCompromisedError.ts';
export type { FileLockOptions } from "./fileLock/fileLockOptions.ts";
export type { FileLockOwner } from "./fileLock/fileLockOwner.ts";

/** 默认参数：切片 5ms、最多等 300ms、租约 5s。 */
const DEFAULT_SLICE_MS = 5;
const DEFAULT_WAIT_MS = 300;
const DEFAULT_LEASE_MS = 5_000;

/** 跨进程租约锁（原子获取 + 过期接管 + fencing token）。 */
export class FileLock {
  /** 锁目录路径。 */
  private readonly lockDir: string;
  /** 等待/租约参数（合并成一个字段，避免类成员膨胀）。 */
  private readonly timing: {
    /** 单次等待切片（毫秒）。 */
    readonly sliceMs: number;
    /** 最长等待（毫秒）。 */
    readonly waitMs: number;
    /** 租约时长（毫秒）。 */
    readonly leaseMs: number;
  };
  /** 本持有者的 token（未持有时为 0）。 */
  private token = 0;
  /** fencing token 水位文件（在锁目录**之外**，释放后保留）。 */
  private readonly watermarkPath: string;

  /**
   * @param targetPath 被保护的文件路径（锁目录取 `<targetPath>.lock`）
   * @param options 等待与租约参数
   */
  public constructor(targetPath: string, options: FileLockOptions = {}) {
    this.lockDir = options.lockDir ?? `${targetPath}.lock`;
    this.watermarkPath = `${this.lockDir}.token`;
    this.timing = {
      sliceMs: options.sliceMs ?? DEFAULT_SLICE_MS,
      waitMs: options.waitMs ?? DEFAULT_WAIT_MS,
      leaseMs: options.leaseMs ?? DEFAULT_LEASE_MS,
    };
  }

  /**
   * 当前持有者信息（诊断与「谁挡住了我」文案用）。
   * @returns 持有者信息；未持有/读不到时为 undefined。
   */
  public holder(): FileLockOwner | undefined {
    return this.readOwner();
  }

  /**
   * 续租：临界区超过 `leaseMs` 时由心跳调用，避免被别的进程当陈旧锁接管。
   *
   * **只写 token 专属的 `lease.<token>` 文件，不改 `owner.json`**。原因：租约过期被接管时，
   * 旧路径已经被 `rename` 给新持有者；若续租还去写 `owner.json`，就可能在「检查 token → 写入」
   * 的窗口里**覆盖新持有者的 token**（经典租约 TOCTOU）。写到 `lease.<oldToken>` 即使落进新
   * 目录也只是多一个无害文件，新持有者的 `owner.json` 不受影响。
   *
   * 若锁已被接管（磁盘 token 不是自己的），返回 false 并放弃本地 token——调用方据此停止心跳，
   * 写盘前的 `assertHeld` 也会拒绝。
   * @returns 仍持有返回 true。
   */
  public renew(): boolean {
    if (this.token === 0) return false;
    if (this.currentToken() !== this.token) {
      this.token = 0;
      return false;
    }
    // 续租写不进去 = 无法再证明租约有效：立即放弃本地持有（guard 随即拒绝写入），
    // 而不是继续持有一个随时可能被接管的名义锁。
    if (!FileLock.writeText(this.leasePath(this.token), String(Date.now()) + '\n')) {
      this.token = 0;
      return false;
    }
    return true;
  }

  /**
   * 生效的租约毫秒数（供调用方计算心跳间隔）。
   * @returns 租约时长（毫秒）。
   */
  public leaseMsOf(): number {
    return this.timing.leaseMs;
  }

  /**
   * 生效的等待毫秒数（供异步封装计算轮询上限）。
   * @returns 最长等待（毫秒）。
   */
  public waitMsOf(): number {
    return this.timing.waitMs;
  }

  /**
   * 尝试获取租约（一次）。
   * @returns 拿到返回 true；被别人持有且租约未过期返回 false
   */
  public tryAcquire(): boolean {
    if (this.createLockDir()) return true;
    // 2026-12-12 CR5：判「陈旧」与「接管」必须针对**同一份**持有者信息。此前两处各自读一次
    // owner.json，中间可被别的进程接管：后到者的 `rename` 会把别人**刚建好的活锁**挪走再
    // 建锁 ⇒ 双持锁（`PathLock` 在 CR3 已用同一手法修过，本类此前未同步）。
    const observed = this.readOwner();
    if (!this.isExpiredOf(observed)) return false;
    return this.takeOver(observed);
  }

  /**
   * 释放锁（幂等；只删自己的锁目录）。
   * @returns 无返回值。
   */
  public release(): void {
    // 从未持有（token=0）时绝不能落到下面的 rmSync：那删的是**当前磁盘上的锁目录**，
    // 若此刻别人正持有，就把对方的临界区删了。调用方常见的 `finally { lock.release() }`
    // 在 `tryAcquire()` 失败时正好走这条路径。
    if (this.token === 0) return;
    if (this.currentToken() !== this.token) {
      // 锁已被别人接管：删掉就是删别人的锁，故只放弃本地 token。
      this.token = 0;
      return;
    }
    rmSync(this.lockDir, { recursive: true, force: true });
    this.token = 0;
  }

  /**
   * 在锁内执行：抢不到就在 `waitMs` 内有界自旋，仍抢不到返回 false（**由调用方降级，不抛错**）。
   *
   * 临界区拿到一个 `guard`：**写盘前必须调一次**，若锁已被接管会抛 {@link LockCompromisedError}
   * （调用方据此放弃写入，而不是覆盖别人的修改）。
   *
   * **吞吐代价（2026-11-01 实测登记，评估结论见 PROJECT_BOARD §203）**：本方法在自旋等待期用
   * `Atomics.wait` 阻塞**整个事件循环**——无竞争回环 ≈52µs/次（可忽略）；竞争时最多阻塞
   * ≈`waitMs`（默认 300ms，实测 349ms 含切片开销）后按 false 降级。工具层一律用
   * {@link AsyncFileLock}（异步轮询 + 全抖动）规避；`sessionSidecars` 已于 2026-11-02 改为
   * **单次 `tryAcquire` + 立即乐观降级**（不再走本方法，竞争时零阻塞）。仍调用本方法的同步
   * 调用方须自行确认 waitMs 可接受。
   * @param fn 临界区函数（入参为 guard）
   * @returns 是否真正在锁内执行了 `fn`
   */
  public withLock(fn: (guard: () => void) => void): boolean {
    const deadline = Date.now() + this.timing.waitMs;
    for (;;) {
      if (this.tryAcquire()) {
        try {
          fn(() => this.assertHeld());
          return true;
        } finally {
          this.release();
        }
      }
      if (Date.now() >= deadline) return false;
      // 同步睡眠：Node 没有 sleepSync，Atomics.wait 是官方支持的阻塞式等待。
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, this.timing.sliceMs);
    }
  }

  /**
   * 核对锁仍属于自己（fencing）。
   * @returns 无返回值。
   */
  public assertHeld(): void {
    const onDisk = this.currentToken();
    if (onDisk !== this.token || onDisk === 0) {
      throw new LockCompromisedError(
        `锁已被接管（期望 token ${String(this.token)}，磁盘 token ${String(onDisk)}）：放弃本次写入以免覆盖别人`,
      );
    }
  }

  /**
   * 原子创建锁目录并写入持有者信息。
   * @returns 创建成功返回 true
   */
  private createLockDir(): boolean {
    try {
      // 自定义锁目录（`<workspace>/.attestkern/locks/<hash>`）的父目录可能尚未创建；
      // 同步 mkdir 一次，避免首个写者因 ENOENT 被误判成「锁被占用」。
      mkdirSync(dirname(this.lockDir), { recursive: true });
      mkdirSync(this.lockDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw err;
    }
    this.token = FileLock.readTokenNumber(this.watermarkPath) + 1;
    this.writeWatermark();
    this.writeOwner();
    return true;
  }

  /**
   * 接管过期锁：`rename` 锁目录（原子，故**只有一个**接管者成功）后再 `mkdir` 建新锁。
   *
   * 2026-12-12 CR5：`rename` 之后必须复核「挪走的确实是刚才判定陈旧的那把锁」。
   * 判定与接管之间别的进程可能已接管并建了新锁——此时挪走的是**活锁**，必须原样放回并放弃，
   * 否则两个持有者都会认为自己持锁（正是本锁要防的分叉）。
   * @param observed 判定过期时读到的持有者信息（无 owner.json 时 undefined）。
   * @returns 接管成功返回 true
   */
  private takeOver(observed: FileLockOwner | undefined): boolean {
    const graveyard = `${this.lockDir}.stale.${process.pid}.${Date.now()}`;
    try {
      renameSync(this.lockDir, graveyard); // 只有一个接管者能成功
    } catch {
      return false; // 别人已经接管 / 锁刚被释放
    }
    const moved = FileLock.readOwnerAt(graveyard);
    if (!FileLock.sameOwner(moved, observed)) {
      // 挪走的是别人刚建好的活锁：放回原位并放弃接管，绝不吞掉活锁。
      try {
        renameSync(graveyard, this.lockDir);
      } catch {
        /* 放不回（原位又被占）：保留在 graveyard 路径，不删别人的锁 */
      }
      return false;
    }
    const token =
      Math.max(moved?.token ?? 0, FileLock.readTokenNumber(this.watermarkPath)) + 1;
    rmSync(graveyard, { recursive: true, force: true });
    try {
      mkdirSync(this.lockDir);
    } catch {
      return false;
    }
    this.token = token;
    this.writeWatermark();
    this.writeOwner();
    return true;
  }

  /**
   * 两份持有者信息是否指同一次持锁（token + pid + host + 刷新时刻）。
   * @param a 其一（可能是「无 owner.json」的 undefined）。
   * @param b 其二。
   * @returns 完全相同为 true。
   */
  private static sameOwner(a: FileLockOwner | undefined, b: FileLockOwner | undefined): boolean {
    if (a === undefined || b === undefined) return a === b;
    return a.token === b.token && a.pid === b.pid && a.host === b.host && a.at === b.at;
  }

  /**
   * 租约是否已过期（读不到持有者信息时按「未过期」处理：保守，不抢活锁）。
   * @param owner 判定前读到的持有者信息（undefined = 只有目录没有 owner.json）。
   * @returns 过期返回 true
   */
  private isExpiredOf(owner: FileLockOwner | undefined): boolean {
    if (owner === undefined) {
      // 只有目录没有 owner.json（极窄的窗口：别人刚 mkdir 还没写）⇒ 用目录 mtime 兜底。
      try {
        return Date.now() - statSync(this.lockDir).mtimeMs > this.timing.leaseMs;
      } catch {
        return false;
      }
    }
    const heartbeat = FileLock.readTokenNumber(this.leasePath(owner.token));
    const at = heartbeat > 0 ? heartbeat : owner.at;
    return Date.now() - at > this.timing.leaseMs;
  }

  /**
   * 某 token 的续租文件路径（token 专属，接管后旧持有者的写入不会碰到新持有者的 owner.json）。
   * @param token fencing token
   * @returns 续租文件绝对路径
   */
  private leasePath(token: number): string {
    return `${this.lockDir}/lease.${String(token)}`;
  }

  /**
   * 尽力写一个小文本文件（续租失败必须如实回传：调用方据此放弃持有，避免名义锁）。
   * @param file 目标路径
   * @param text 内容
   * @returns 写入成功 true；失败 false（不抛）
   */
  private static writeText(file: string, text: string): boolean {
    try {
      writeFileSync(file, text, 'utf8');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 读某个 token 水位文件的数值。
   * @param file 水位文件路径
   * @returns token；缺失/损坏返回 0
   */
  private static readTokenNumber(file: string): number {
    try {
      const value = Number.parseInt(readFileSync(file, 'utf8').trim(), 10);
      return Number.isFinite(value) && value >= 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  /**
   * 写 token 水位（在锁目录之外，释放后保留 ⇒ 下一次获取仍能单调递增）。
   * @returns 无返回值。
   */
  private writeWatermark(): void {
    try {
      writeFileSync(this.watermarkPath, String(this.token) + '\n', 'utf8');
    } catch {
      // 水位写不进去时仍以本次 token 持锁；下一次获取可能复用 token，guard 会保守拒绝。
    }
  }

  /**
   * 读磁盘上的 token（无锁 / 无持有者信息按 0）。
   * @returns token
   */
  private currentToken(): number {
    return FileLock.readToken(this.lockDir);
  }

  /**
   * 读某个锁目录的 token。
   * @param dir 锁目录
   * @returns token；缺失/损坏返回 0
   */
  private static readToken(dir: string): number {
    const owner = FileLock.readOwnerAt(dir);
    return owner === undefined ? 0 : owner.token;
  }

  /**
   * 读当前锁目录的持有者信息。
   * @returns 持有者信息；缺失/损坏返回 undefined
   */
  private readOwner(): FileLockOwner | undefined {
    return FileLock.readOwnerAt(this.lockDir);
  }

  /**
   * 读指定锁目录的持有者信息。
   * @param dir 锁目录
   * @returns 持有者信息；缺失/损坏返回 undefined
   */
  private static readOwnerAt(dir: string): FileLockOwner | undefined {
    const file = `${dir}/owner.json`;
    if (!existsSync(file)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<FileLockOwner>;
      if (typeof parsed.token !== 'number' || typeof parsed.at !== 'number') return undefined;
      return {
        token: parsed.token,
        at: parsed.at,
        pid: typeof parsed.pid === 'number' ? parsed.pid : 0,
        host: typeof parsed.host === 'string' ? parsed.host : '',
      };
    } catch {
      return undefined;
    }
  }

  /**
   * 写持有者信息（含 fencing token、pid、主机名、刷新时刻）。
   * @returns 无返回值。
   */
  private writeOwner(): void {
    const owner: FileLockOwner = {
      token: this.token,
      pid: process.pid,
      host: hostname(),
      at: Date.now(),
    };
    try {
      writeFileSync(`${this.lockDir}/owner.json`, JSON.stringify(owner) + '\n', 'utf8');
    } catch {
      /* 排障信息写不进去不影响互斥语义（token 缺失时守卫会保守拒绝） */
    }
  }
}
