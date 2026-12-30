/**
 * 写租约契约与实现（从 `WorkspaceFileCoordinator` 拆出；协调器已达到「上帝类」阈值，
 * 租约只封装「持锁期间可安全做的文件操作」）。
 *
 * ## UTF-8 BOM 口径（2026-12-12 CR4）
 *
 * 读入一律**剥掉**起始 BOM：BOM 是不可见字符，留着会让补丁的首个 hunk、edit 的首个
 * 匹配锚点必然失配（「同样一份带 BOM 的文本，配置能读、补丁不能改」）。
 * 回写**保留原文件的 BOM 策略**：写前看目标文件头三个字节，原来有 BOM 就补回一个——
 * 否则一次补丁会把 Windows 上常见的 BOM 文件悄悄改成无 BOM 形态。
 */
import { createHash } from 'node:crypto';
import { open, readFile, type FileHandle } from 'node:fs/promises';
import type { AsyncFileLock } from '../../../util/api/locks.ts';
import { atomicFileWriter } from '../../../util/api/fileAccess.ts';
import { FileErrorCode } from '../../../../foundation/fileErrorCode.ts';
import { WriteOwnership } from '../../../../foundation/writeOwnership.ts';
import { TextBom } from '../../../../foundation/textBom.ts';
import type { FileWriteLease } from "./fileWriteLeaseHandle/fileWriteLease.ts";
export type { FileWriteLease } from "./fileWriteLeaseHandle/fileWriteLease.ts";

/** UTF-8 BOM 的字节序列（EF BB BF）。 */
const BOM_BYTES = [0xef, 0xbb, 0xbf] as const;

/** 写租约实现。 */
export class FileWriteLeaseHandle implements FileWriteLease {
  /** 绝对路径。 */
  public preservedBom = false;
  public readonly absolutePath: string;
  /** 已持有的跨进程锁。 */
  private readonly lock: AsyncFileLock;

  /**
   * @param absolutePath 绝对路径。
   * @param lock 已持有的跨进程锁。
   */
  public constructor(absolutePath: string, lock: AsyncFileLock) {
    this.absolutePath = absolutePath;
    this.lock = lock;
  }

  /**
   * 读取当前内容（已剥起始 BOM）。
   * @returns 内容；文件不存在时 undefined。
   */
  public async read(): Promise<string | undefined> {
    try {
      return TextBom.strip(await readFile(this.absolutePath, 'utf8'));
    } catch (error) {
      if (FileErrorCode.of(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  /**
   * 原子写入（不自动备份）；原文件带 BOM 时按原策略补回。
   * @param content 完整内容。
   * @returns 写入完成。
   */
  public async write(content: string): Promise<void> {
    this.guard();
    const onDisk = await this.hasBomOnDisk();
    this.preservedBom = onDisk;
    await atomicFileWriter.write(this.absolutePath, onDisk ? TextBom.prepend(content) : content, {
      preserveMode: true,
      // fencing 压到 rename 前一刻：写前 guard 与真正替换之间仍可能被接管，而
      // AtomicFileWriter 的 rename 重试窗口可达 ~1.5s（盘满/AV 占用时恰好并发）。
      beforeRenameAttempt: () => this.guard(),
    });
  }

  private createdBackup: string | undefined;
  public get backupDigest(): string | undefined {
    return this.createdBackup;
  }

  /** 独占创建首份逐字节备份，既有文件由原所有者保留。 */
  public async backup(): Promise<void> {
    this.createdBackup = undefined;
    const bytes = await readFile(this.absolutePath).catch((error: Error) => {
      if (FileErrorCode.of(error) !== 'ENOENT') throw error;
      return undefined;
    });
    if (!bytes) return;
    this.guard();
    if (await atomicFileWriter.createExclusive(WriteOwnership.backupPath(this.absolutePath), bytes, () => this.guard())) {
      this.createdBackup = createHash('sha256').update(bytes).digest('hex');
    }
  }

  /**
   * 删除目标文件（不存在视为成功）。
   * @returns 删除完成。
   */
  public async remove(): Promise<void> {
    this.guard();
    await atomicFileWriter.remove(this.absolutePath);
  }

  /**
   * 写盘前核对跨进程锁仍属于自己。
   * @returns 无返回值。
   * @throws LockCompromisedError 锁已被接管时抛出。
   */
  public guard(): void {
    this.lock.guard();
  }

  /**
   * 目标文件当前是否以 UTF-8 BOM 开头（只读前三个字节，不做整文件读）。
   * @returns 有 BOM 时为 true；文件不存在时为 false。
   * @throws 非 ENOENT 的读取错误（fail-closed，不把「读不到」当成「无 BOM」）。
   */
  private async hasBomOnDisk(): Promise<boolean> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(this.absolutePath, 'r');
      const head = Buffer.alloc(BOM_BYTES.length);
      const { bytesRead } = await handle.read(head, 0, BOM_BYTES.length, 0);
      return (
        bytesRead === BOM_BYTES.length &&
        head[0] === BOM_BYTES[0] &&
        head[1] === BOM_BYTES[1] &&
        head[2] === BOM_BYTES[2]
      );
    } catch (error) {
      if (FileErrorCode.of(error) === 'ENOENT') return false;
      throw error;
    } finally {
      await handle?.close();
    }
  }
}
