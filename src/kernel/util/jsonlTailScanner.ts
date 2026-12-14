import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';

/** 有界 JSONL 尾部扫描器：按块读取并逐行回调，避免保留整段窗口。 */
export class JsonlTailScanner {
  private static readonly CHUNK_BYTES = 64 * 1024;

  private constructor() {}

  /**
   * 读取文件尾部的完整行。
   * @param path JSONL 文件路径。
   * @param maxReadBytes 最大尾部窗口。
   * @returns 完整行、窗口截断与残行状态。
   */
  public static scan(
    path: string,
    maxReadBytes: number,
  ): {
    readonly lines: readonly string[];
    readonly truncated: boolean;
    readonly unterminated: boolean;
  } {
    const lines: string[] = [];
    const result = JsonlTailScanner.scanEach(path, maxReadBytes, (line) => {
      lines.push(line);
    });
    return { ...result, lines };
  }

  /**
   * 逐行扫描文件尾部，回调完成即释放该行原始缓冲。
   * @param path JSONL 文件路径。
   * @param maxReadBytes 最大尾部窗口。
   * @param onLine 完整行回调。
   * @returns 窗口截断与残行状态。
   */
  public static scanEach(
    path: string,
    maxReadBytes: number,
    onLine: (line: string) => void,
  ): { readonly truncated: boolean; readonly unterminated: boolean } {
    if (!Number.isInteger(maxReadBytes) || maxReadBytes < 1) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'maxReadBytes 必须是正整数');
    }
    const size = statSync(path).size;
    const start = Math.max(0, size - maxReadBytes);
    const truncated = start > 0;
    const fd = openSync(path, 'r');
    const pending: Buffer[] = [];
    let pendingLength = 0;
    let position = start;
    let discarding = truncated;
    try {
      while (position < size) {
        const length = Math.min(JsonlTailScanner.CHUNK_BYTES, size - position);
        const buffer = Buffer.allocUnsafe(length);
        const read = readSync(fd, buffer, 0, length, position);
        /* v8 ignore next -- 普通文件在 position<size 时 read=0 仅防御并发截断，无法在同步调用内注入 */
        if (read === 0) break;
        position += read;
        let segmentStart = 0;
        for (let index = 0; index < read; index += 1) {
          if (buffer[index] !== 0x0a) continue;
          if (discarding) {
            discarding = false;
            segmentStart = index + 1;
            continue;
          }
          pending.push(buffer.subarray(segmentStart, index));
          pendingLength += index - segmentStart;
          onLine(Buffer.concat(pending, pendingLength).toString('utf8'));
          pending.length = 0;
          pendingLength = 0;
          segmentStart = index + 1;
        }
        if (!discarding && segmentStart < read) {
          pending.push(buffer.subarray(segmentStart, read));
          pendingLength += read - segmentStart;
        }
      }
    } finally {
      closeSync(fd);
    }
    return {
      truncated,
      unterminated: (truncated && discarding) || pendingLength > 0,
    };
  }
}
