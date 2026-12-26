import { closeSync, openSync, readSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * JSONL 同步流式行读取（单一实现，2026-11-10 信息保全）。
 *
 * 为什么需要：效果日志 / 授权台账此前 `readFileSync` 整读 + `split`，文件随会话增长后
 * resume 会整份进内存。跨块解码用 `StringDecoder` 防止 UTF-8 多字节字符被切断。
 * 单行上限只用于识别损坏文件；正常条目远小于上限。
 */
export class JsonlLines {
  /** 默认单行字节上限（1 MiB）。 */
  public static readonly DEFAULT_MAX_LINE_BYTES = 1024 * 1024;

  /** 读块大小（64 KiB）。 */
  private static readonly CHUNK_BYTES = 64 * 1024;

  public constructor(
    private readonly files: Pick<typeof import('node:fs'), 'openSync' | 'readSync' | 'closeSync'> =
      { openSync, readSync, closeSync },
  ) {}

  /**
   * 逐行同步读取（不含行终止符）。
   * @param path 文件路径。
   * @param onLine 每行回调（可抛错，异常原样穿透）。
   * @param maxLineBytes 单行字节上限（超限抛错）。
   * @returns 无返回值。
   * @throws Error 单行超过 `maxLineBytes`。
   */
  public forEach(
    path: string,
    onLine: (line: string) => void,
    maxLineBytes: number = JsonlLines.DEFAULT_MAX_LINE_BYTES,
  ): void {
    const fd = this.files.openSync(path, 'r');
    const buffer = Buffer.alloc(JsonlLines.CHUNK_BYTES);
    const decoder = new StringDecoder('utf8');
    let carry = '';
    try {
      for (;;) {
        const read = this.files.readSync(fd, buffer, 0, buffer.length, null);
        if (read <= 0) break;
        carry += decoder.write(buffer.subarray(0, read));
        let newline = carry.indexOf('\n');
        while (newline >= 0) {
          onLine(carry.slice(0, newline).replace(/\r$/u, ''));
          carry = carry.slice(newline + 1);
          newline = carry.indexOf('\n');
        }
        if (Buffer.byteLength(carry, 'utf8') > maxLineBytes) {
          throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
            `JSONL 单行超过上限 ${String(maxLineBytes)} 字节：${path}`,
          );
        }
      }
      carry += decoder.end();
      if (carry !== '') onLine(carry.replace(/\r$/u, ''));
    } finally {
      this.files.closeSync(fd);
    }
  }
}
