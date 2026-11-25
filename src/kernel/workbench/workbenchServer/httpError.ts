
/** 带 HTTP 状态的请求错误（handle 的 catch 据此回状态码，不落 500）。 */
export class HttpError extends Error {
  public constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}
