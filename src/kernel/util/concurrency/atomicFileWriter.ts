/**
 * 原子文本/字节写入：**同目录唯一临时文件 + rename（失败有界重试）**，让读者永远看到
 * 「旧完整内容」或「新完整内容」，而不是写了一半的撕裂文件。
 *
 * 为什么不能只用 `writeFile(target)`：Node 的 `writeFile` 先截断再写。另一个会话/进程在
 * 截断与写完之间读文件，会拿到**空串或半截内容**（模型据此改代码会把文件改坏）；进程在此时
 * 崩溃则文件永久停在一半。`rename` 在同一文件系统内是原子的，这是解决该问题的标准做法。
 *
 * Windows 上杀毒/索引器短暂占用会让 `rename` 返回 `EPERM/EBUSY`。这里按**指数退避 + 抖动**
 * 有界重试（最多 20 次），仍失败则抛错——不静默退化为非原子写。
 *
 * 2026-11-08 审计 P1：本仓原有五处手写「固定 `.tmp` 名 + rename」实现（JSONL / JSON KV /
 * 长期记忆 / 长时程 features / 有界 JSONL）：固定临时名会让两个写者互相踩踏，且都没有
 * Windows EPERM 重试与 fsync。现全部收敛到本类的 `write` / `writeBytes`（异步）与
 * `writeSync`（同步调用点，语义相同），第二份手写实现随之删除。
 *
 * `durable: true` 额外对临时文件 `fsync`（并在 POSIX 上 sync 父目录）：适合账本/审计等
 * **掉电后必须仍在**的数据；普通工作区文件默认不付这笔代价。
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, fsyncSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { chmod, link, mkdir, open, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { FileErrorCode } from '../../../foundation/fileErrorCode.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import type { AtomicWriteOptions } from "./atomicFileWriter/atomicWriteOptions.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { AtomicWriteOptions } from "./atomicFileWriter/atomicWriteOptions.ts";

/** 只暴露写入与替换时实际用到的文件操作。 */
export const atomicFileSystem = Object.freeze({
  chmodSync, closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync,
  chmod, link, mkdir, open, rename, unlink, writeFile,
  stat: (path: string) => stat(path),
  statSync: (path: string) => statSync(path),
});

const atomicTiming = Object.freeze({
  randomBytes: (size: number) => randomBytes(size),
  jitter: () => Math.random(),
  wait: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
  waitSync: (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
});

/** 原子文件写入器（无状态）。 */
export class AtomicFileWriter {
  /** `rename` 最多尝试次数（含首次）。 */
  private static readonly MAX_RENAME_ATTEMPTS = 20;

  public constructor(
    private readonly files = atomicFileSystem,
    private readonly host: Pick<NodeJS.Process, 'pid' | 'platform'> = process,
    private readonly timing = atomicTiming,
  ) {}

  /** 先完成临时文件，再原子发布到空位。已有目标时不覆盖。 */
  public async createExclusive(target: string, bytes: Uint8Array, guard: () => void): Promise<boolean> {
    const temp = this.tempPathOf(target);
    const handle = await this.files.open(temp, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      guard();
      try {
        await this.files.link(temp, target);
        return true;
      } catch (error) {
        if (FileErrorCode.of(error) === 'EEXIST') return false;
        throw error;
      }
    } finally {
      await this.files.unlink(temp);
    }
  }

  /**
   * 原子写入文本（父目录不存在时自动创建）。
   * @param target 目标绝对路径。
   * @param content 完整内容。
   * @param options 权限保留、耐久性与测试钩子等选项。
   * @returns 写入完成（rename 已落地）。
   */
  public async write(
    target: string,
    content: string,
    options: AtomicWriteOptions = {},
  ): Promise<void> {
    await this.writeBytes(target, Buffer.from(content, 'utf8'), options);
  }

  /**
   * 原子写入字节（2026-11-08 审计 P2：内容寻址附件落盘需要二进制原子写）。
   *
   * 与 {@link write} 共用同一套唯一临时名 + rename 重试；调用方往往按内容摘要命名目标，
   * 因此这里的 rename 允许覆盖已存在的同名文件（同名 ⇒ 同内容，覆盖幂等）。
   * @param target 目标绝对路径。
   * @param bytes 完整字节。
   * @param options 权限保留、耐久性与测试钩子等选项。
   * @returns 写入完成（rename 已落地）。
   */
  public async writeBytes(
    target: string,
    bytes: Uint8Array,
    options: AtomicWriteOptions = {},
  ): Promise<void> {
    await this.files.mkdir(dirname(target), { recursive: true });
    const mode = AtomicFileWriter.resolveMode(await this.modeOf(target), options);
    await this.commit(target, bytes, mode, options);
  }

  /**
   * 同步原子写入文本（2026-11-08 审计 P1：长期记忆 / 长时程状态件是同步 API，不能改签名）。
   *
   * 语义与 {@link write} 逐条相同（唯一临时名、Windows EPERM 有界重试、可选 fsync）；
   * 同步调用点独占等待重试，不会把「非原子写」留在磁盘上。
   * @param target 目标绝对路径。
   * @param content 完整内容。
   * @param options 权限保留、耐久性与测试钩子等选项。
   * @returns 写入完成（rename 已落地）。
   */
  public writeSync(
    target: string,
    content: string,
    options: AtomicWriteOptions = {},
  ): void {
    this.files.mkdirSync(dirname(target), { recursive: true });
    const mode = AtomicFileWriter.resolveMode(this.modeOfSync(target), options);
    const temp = this.tempPathOf(target);
    let renamed = false;
    try {
      if (options.durable === true) {
        const fd = this.files.openSync(temp, 'w', mode);
        try {
          this.files.writeFileSync(fd, content, 'utf8');
          this.files.fsyncSync(fd);
        } finally {
          this.files.closeSync(fd);
        }
      } else {
        this.files.writeFileSync(temp, content, mode === undefined ? {} : { encoding: 'utf8', mode });
      }
      if (mode !== undefined && this.host.platform !== 'win32') {
        try {
          this.files.chmodSync(temp, mode);
        } catch {
          // 权限保留是尽力而为：不改写「内容已完整」这一事实。
        }
      }
      this.renameWithRetrySync(temp, target, {
        ...(options.beforeRenameAttempt === undefined
          ? {}
          : { beforeAttempt: options.beforeRenameAttempt }),
      });
      renamed = true;
      if (options.durable === true) this.syncDirectorySync(dirname(target));
    } finally {
      if (!renamed) {
        try {
          this.files.unlinkSync(temp);
        } catch {
          // 临时文件可能根本没创建；清理失败不影响原始错误。
        }
      }
    }
  }

  /**
   * 删除文件（不存在视为成功）。
   * @param target 目标绝对路径。
   * @returns 无返回值。
   */
  public async remove(target: string): Promise<void> {
    await this.files.unlink(target).catch((error: unknown) => {
      if (AtomicFileWriter.codeOf(error) !== 'ENOENT') throw error;
    });
  }

  /**
   * 同步重命名任意路径（文件或目录），复用 Windows 占用错误的有界退避。
   * @param from 源路径。
   * @param to 目标路径。
   * @param beforeAttempt 每次尝试前的测试或 fencing 钩子。
   * @returns 无返回值。
   */
  public renamePathSync(
    from: string,
    to: string,
    beforeAttempt?: ((attempt: number) => void) | undefined,
  ): void {
    this.renameWithRetrySync(from, to, {
      targetKind: 'any',
      ...(beforeAttempt === undefined ? {} : { beforeAttempt }),
    });
  }

  /**
   * 写临时文件并 rename 到目标（异步路径的共用实现）。
   * @param target 目标路径。
   * @param payload 文本或字节。
   * @param mode 临时文件权限位（undefined = 平台默认）。
   * @param options 耐久性与测试钩子。
   * @returns 无返回值。
   */
  private async commit(
    target: string,
    payload: string | Uint8Array,
    mode: number | undefined,
    options: AtomicWriteOptions,
  ): Promise<void> {
    const temp = this.tempPathOf(target);
    let renamed = false;
    try {
      if (options.durable === true) {
        const handle = await this.files.open(temp, 'w', mode);
        try {
          await handle.writeFile(payload);
          await handle.sync();
        } finally {
          await handle.close();
        }
      } else {
        await this.files.writeFile(temp, payload, mode === undefined ? {} : { mode });
      }
      if (mode !== undefined && this.host.platform !== 'win32') {
        await this.files.chmod(temp, mode).catch(() => undefined);
      }
      await this.renameWithRetry(temp, target, options.beforeRenameAttempt);
      renamed = true;
      if (options.durable === true) await this.syncDirectory(dirname(target));
    } finally {
      if (!renamed) {
        await this.files.unlink(temp).catch(() => undefined);
      }
    }
  }

  /**
   * 合并「显式模式 / 保留旧模式」两种口径。
   * @param existing 目标文件现有权限位（undefined = 不存在或不可读）。
   * @param options 调用方选项。
   * @returns 临时文件权限位；undefined 表示交给平台默认。
   */
  private static resolveMode(
    existing: number | undefined,
    options: AtomicWriteOptions,
  ): number | undefined {
    if (options.mode !== undefined) return options.mode;
    return options.preserveMode === false ? undefined : existing;
  }

  /**
   * 读目标文件权限位（仅 POSIX 有意义）。
   * @param target 目标路径。
   * @returns `mode & 0o777`；文件不存在或平台为 Windows 时 undefined。
   */
  private async modeOf(target: string): Promise<number | undefined> {
    if (this.host.platform === 'win32') return undefined;
    try {
      const info = await this.files.stat(target);
      return info.isFile() ? info.mode & 0o777 : undefined;
    } catch (error) {
      if (AtomicFileWriter.codeOf(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  /**
   * 同步读目标文件权限位（仅 POSIX 有意义）。
   * @param target 目标路径。
   * @returns `mode & 0o777`；文件不存在或平台为 Windows 时 undefined。
   */
  private modeOfSync(target: string): number | undefined {
    if (this.host.platform === 'win32') return undefined;
    try {
      const info = this.files.statSync(target);
      return info.isFile() ? info.mode & 0o777 : undefined;
    } catch (error) {
      if (AtomicFileWriter.codeOf(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  /**
   * 生成同目录临时文件名（隐藏前缀 + pid + 随机后缀，避免并发撞名）。
   * @param target 目标路径。
   * @returns 临时文件绝对路径。
   */
  private tempPathOf(target: string): string {
    const suffix = this.timing.randomBytes(6).toString('hex');
    return join(dirname(target), `.${basename(target)}.attestkern-${String(this.host.pid)}-${suffix}.tmp`);
  }

  /**
   * POSIX 上 sync 父目录，保证 rename 目录项也落盘（Windows 目录句柄 fsync 不可用/无意义）。
   * @param dir 目录。
   * @returns 无返回值。
   */
  private async syncDirectory(dir: string): Promise<void> {
    if (this.host.platform === 'win32') return;
    try {
      const handle = await this.files.open(dir, 'r');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch {
      // 目录 fsync 失败不改变"文件已 rename"的事实；不把可选耐久性变成写失败。
    }
  }

  /**
   * 同步 POSIX 父目录 fsync（同 {@link syncDirectory}；Windows 跳过）。
   * @param dir 目录。
   * @returns 无返回值。
   */
  private syncDirectorySync(dir: string): void {
    if (this.host.platform === 'win32') return;
    try {
      const fd = this.files.openSync(dir, 'r');
      try {
        this.files.fsyncSync(fd);
      } finally {
        this.files.closeSync(fd);
      }
    } catch {
      // 同异步版本：可选耐久性失败不上抛。
    }
  }

  /**
   * 带指数退避的 rename（仅对 Windows 上可恢复的占用错误重试）。
   * @param from 临时文件。
   * @param to 目标文件。
   * @param beforeAttempt 测试缝（可选）：每次尝试前调用，抛错即模拟该次失败。
   * @returns 无返回值。
   * @throws 超过重试次数或不可恢复错误。
   */
  private async renameWithRetry(
    from: string,
    to: string,
    beforeAttempt?: ((attempt: number) => void) | undefined,
  ): Promise<void> {
    this.assertReplaceableTarget(to);
    let last: unknown;
    for (let attempt = 0; attempt < AtomicFileWriter.MAX_RENAME_ATTEMPTS; attempt += 1) {
      try {
        beforeAttempt?.(attempt);
        await this.files.rename(from, to);
        return;
      } catch (error) {
        last = error;
        if (!AtomicFileWriter.retryable(error)) throw error;
        // Windows 上读者用普通 `readFile` 打开目标时，rename 会短暂 EPERM（目标句柄未共享 delete）。
        // 退避上限 100ms：持续读压力下也能在 ~1.5s 内等到一个关闭窗口；仍失败则如实报错。
        const delay = Math.min(100, 5 * 2 ** attempt) + Math.floor(this.timing.jitter() * 10);
        await this.timing.wait(delay);
      }
    }
    throw new AttestError(ErrorCode.INTERNAL_ERROR, 
      `原子替换失败（${String(AtomicFileWriter.MAX_RENAME_ATTEMPTS)} 次重试后目标仍被占用或不可写）: ${String(to)}` +
        `；原因：${String(ErrorMessage.of(last))}`,
      { cause: last },
    );
  }

  /**
   * 同步版 rename 重试（退避用 `Atomics.wait` 阻塞当前线程；次数与判定同异步版）。
   * @param from 临时文件。
   * @param to 目标文件。
   * @param beforeAttempt 测试缝（可选）。
   * @returns 无返回值。
   * @throws 超过重试次数或不可恢复错误。
   */
  private renameWithRetrySync(
    from: string,
    to: string,
    options: {
      readonly beforeAttempt?: ((attempt: number) => void) | undefined;
      readonly targetKind?: 'file' | 'any' | undefined;
    } = {},
  ): void {
    if (options.targetKind !== 'any') this.assertReplaceableTarget(to);
    let last: unknown;
    for (let attempt = 0; attempt < AtomicFileWriter.MAX_RENAME_ATTEMPTS; attempt += 1) {
      try {
        options.beforeAttempt?.(attempt);
        this.files.renameSync(from, to);
        return;
      } catch (error) {
        last = error;
        if (!AtomicFileWriter.retryable(error)) throw error;
        const delay = Math.min(100, 5 * 2 ** attempt) + Math.floor(this.timing.jitter() * 10);
        this.timing.waitSync(delay);
      }
    }
    throw new AttestError(ErrorCode.INTERNAL_ERROR, 
      `原子替换失败（${String(AtomicFileWriter.MAX_RENAME_ATTEMPTS)} 次重试后目标仍被占用或不可写）: ${String(to)}` +
        `；原因：${String(ErrorMessage.of(last))}`,
      { cause: last },
    );
  }

  /**
   * 判断错误是否值得重试（Windows 杀毒/索引器占用）。
   * @param error 任意错误。
   * @returns 可重试时为 true。
   */
  private static retryable(error: unknown): boolean {
    const code = AtomicFileWriter.codeOf(error);
    return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY' || code === 'EEXIST';
  }

  /** 目标必须是普通文件或不存在；目录等类型立即失败，不做无意义重试。 */
  private assertReplaceableTarget(target: string): void {
    try {
      if (this.files.statSync(target).isFile()) return;
    } catch (error) {
      if (AtomicFileWriter.codeOf(error) === 'ENOENT') return;
      throw error;
    }
    throw new AttestError(ErrorCode.INTERNAL_ERROR, `原子替换目标不是普通文件: ${target}`);
  }

  /**
   * 取错误码。
   * @param error 任意错误。
   * @returns `code` 字段；没有时 undefined。
   */
  private static codeOf(error: unknown): string | undefined {
    return typeof error === 'object' && error !== null
      ? (error as { code?: string }).code
      : undefined;
  }
}

/** 同一份不可变的系统适配器。临时文件、重试与错误状态只属于本次调用。 */
export const atomicFileWriter = Object.freeze(new AtomicFileWriter());
