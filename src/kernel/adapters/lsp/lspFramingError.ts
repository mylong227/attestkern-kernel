/**
 * LSP stdio 分帧被拒的原因码。
 *
 * 两种上限（头窗口 / 声明帧长）都表示「连接已不可信」，调用方需要机读区分它们与
 * 进程退出、请求超时等其它失败，故收敛为同一错误类上的稳定码。
 */
export type LspFramingErrorCode = 'header-too-large' | 'frame-too-large';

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
