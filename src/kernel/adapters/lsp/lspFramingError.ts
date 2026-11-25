
import type { LspFramingErrorCode } from "./lspFramingError/lspFramingErrorCode.ts";
export type { LspFramingErrorCode } from "./lspFramingError/lspFramingErrorCode.ts";

/**
 * LSP 分帧超限错误：以**结构化**形式拒绝全部在途请求（fail-closed）。
 *
 * 为什么不是裸 `Error`：调用方/判据需要按 `code` 分支（如把超限归因到对端协议错误），
 * 并从 `limitBytes` 读出触发的上限，而不是解析中文文案。
 */
export class LspFramingError extends Error {
  /** 机读原因码。 */
  public readonly code: LspFramingErrorCode;
  /** 触发的字节上限。 */
  public readonly limitBytes: number;

  /**
   * @param code 机读原因码。
   * @param message 可读原因。
   * @param limitBytes 触发的字节上限。
   */
  public constructor(code: LspFramingErrorCode, message: string, limitBytes: number) {
    super(message);
    this.name = 'LspFramingError';
    this.code = code;
    this.limitBytes = limitBytes;
  }
}
