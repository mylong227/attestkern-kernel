
/** refresh_token 换新令牌请求。 */
export interface OAuthRefreshRequest {
  /** 令牌端点。 */
  readonly tokenEndpoint: string;
  /** 客户端标识。 */
  readonly clientId: string;
  /** 授权服务器给的 refresh token。 */
  readonly refreshToken: string;
  /** 机密客户端可给 secret。 */
  readonly clientSecret?: string | undefined;
  /** RFC 8707 resource。 */
  readonly resource?: string | undefined;
  /** fetch 注入。 */
  readonly fetchImpl?: typeof fetch | undefined;
}
