import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';

/**
 * 文本文件读取上限（2026-11-07 审计 P1-27）。
 *
 * 写类文件工具（edit / write / apply_patch）需要先读原文件做基线比对与三方合并，
 * 但它们此前直接 `readFile` 整文件——「限长读」只存在于协调器的部分路径，超大文件
 * 仍能把宿主读爆。本类提供**读前 stat 检查**（8 MiB 文本上限；超过即 fail-closed，
 * 由调用方转成可行动错误）。
 */
import type { Stats } from 'node:fs';

/** 读取前大小闸：构造时注入 stat，调用方持有一个实例。 */
export class FileReadLimit {
  /** 单文件文本读取上限（8 MiB）。 */
  public static readonly MAX_TEXT_BYTES = 8 * 1024 * 1024;

  public constructor(
    private readonly statFile: (file: string) => Promise<Pick<Stats, 'isDirectory' | 'isFile' | 'size'>>,
  ) {}

  /**
   * 读前检查文件体积（不存在时静默通过——由后续 readFile 按原语义报 ENOENT）。
   *
   * @param absolutePath 绝对路径。
   * @returns 无返回值（在限内时静默通过）。
   * @throws Error 超过 {@link FileReadLimit.MAX_TEXT_BYTES}。
   */
  public async assertWithin(absolutePath: string): Promise<void> {
    let info: Awaited<ReturnType<typeof this.statFile>>;
    try {
      info = await this.statFile(absolutePath);
    } catch {
      // 不存在/不可 stat：交给实际读取路径报原始错误（保持既有错误语义）。
      return;
    }
    // 目录交给 readFile 按原语义抛 EISDIR（调用方对「读不到 ≠ 新建」有既定错误口径）；
    // FIFO/设备/套接字整读会无限阻塞，必须在这里拒绝。
    if (info.isDirectory()) {
      return;
    }
    if (!info.isFile()) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT,
        `不是常规文件：${absolutePath}；拒绝整文件读入（FIFO/设备/目录请改用对应工具）`,
      );
    }
    if (info.size > FileReadLimit.MAX_TEXT_BYTES) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
        `文件过大（${String(info.size)} 字节 > ${String(FileReadLimit.MAX_TEXT_BYTES)} 字节上限）：拒绝整文件读入；请改用分段/流式手段`,
      );
    }
  }
}
