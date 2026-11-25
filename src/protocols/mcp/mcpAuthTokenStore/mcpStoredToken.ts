
/** 一条持久化令牌。 */
export interface McpStoredToken {
  /** 访问令牌。 */
  readonly accessToken: string;
  /** 刷新令牌（若授权服务器给）。 */
  readonly refreshToken?: string | undefined;
  /** 绝对过期时间（毫秒）。 */
  readonly expiresAt: number;
  /** 令牌端点（后续 refresh 用）。 */
  readonly tokenEndpoint: string;
  /** 客户端标识。 */
  readonly clientId: string;
  /** 受保护资源（键）。 */
  readonly resource: string;
  /**
   * 授权服务器 issuer（RFC 8414/9207）。
   *
   * 2026-07-28 安全要求：凭据绑定到签发它的授权服务器，**不得**跨 issuer 复用。
   * 旧条目没有该字段 ⇒ 在要求 issuer 的路径上视为不可用（fail-closed，需重新授权）。
   */
  readonly issuer?: string | undefined;
  /** 申请的 scope。 */
  readonly scopes?: readonly string[] | undefined;
}
