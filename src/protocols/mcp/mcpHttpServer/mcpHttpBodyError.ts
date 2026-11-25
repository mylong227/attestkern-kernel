
/**
 * 请求体读取失败（带建议的 HTTP 状态码）。
 *
 * 用类而非裸 Error：调用点要区分「超限 413 / 超时 408 / 其它 400」，字符串匹配不可靠。
 */
export class McpHttpBodyError extends Error {
  /** 建议的 HTTP 状态码。 */
  public readonly status: number;

  /**
   * @param message 可读原因。
   * @param status 建议的 HTTP 状态码。
   */
  public constructor(message: string, status: number) {
    super(message);
    this.name = 'McpHttpBodyError';
    this.status = status;
  }
}
