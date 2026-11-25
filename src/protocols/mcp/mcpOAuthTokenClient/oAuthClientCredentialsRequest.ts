
export interface OAuthClientCredentialsRequest {
  /** 令牌端点（OAuth 2.1 token endpoint）。 */
  readonly tokenEndpoint: string;
  /** 客户端标识。 */
  readonly clientId: string;
  /** 客户端密钥（调用方负责从 env/保险库取）。 */
  readonly clientSecret: string;
  /** RFC 8707 resource。 */
  readonly resource?: string | undefined;
  /** 申请的 scope。 */
  readonly scopes?: readonly string[] | undefined;
  /** fetch 注入（测试用）。 */
  readonly fetchImpl?: typeof fetch | undefined;
}
