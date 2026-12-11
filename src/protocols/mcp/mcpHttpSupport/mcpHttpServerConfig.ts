
/** Streamable HTTP 监听配置。 */
export interface McpHttpServerConfig {
  readonly authorize?: import('../../../contracts/ports/security/httpOperationAuthorizer.ts').HttpOperationAuthorizer;
  /** 绑定主机（默认 `127.0.0.1` 由调用方给出；本类不做隐式回落）。 */
  readonly host: string;
  /** 端口（`0` 表示由内核分配，`listen()` 回报真实端口）。 */
  readonly port: number;
  /** 端点路径（默认 `/mcp`；必须以 `/` 开头）。 */
  readonly path?: string | undefined;
  /** 请求体字节上限（默认 1 MiB）。 */
  readonly bodyLimitBytes?: number | undefined;
  /** 读取请求体超时毫秒（默认 10 s）。 */
  readonly readTimeoutMs?: number | undefined;
  /** CORS `Access-Control-Allow-Origin`（默认仅回环回显，见 {@link McpHttp.CORS_ORIGIN_LOOPBACK_ECHO}）。 */
  readonly corsOrigin?: string | undefined;
  /**
   * Bearer 令牌（2026-10-27 审计收口）：非空时**所有**请求都要求
   * `Authorization: Bearer <token>`（或 `?token=`）；非回环绑定必须配令牌。
   * 缺省由构造方回落 `ATTESTKERN_SERVE_TOKEN` 环境变量。
   */
  readonly token?: string | undefined;
}
