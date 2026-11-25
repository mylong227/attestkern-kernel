
/** 授权码 + PKCE 换令牌请求。 */
export interface OAuthAuthorizationCodeRequest {
  /** 令牌端点。 */
  readonly tokenEndpoint: string;
  /** 客户端标识。 */
  readonly clientId: string;
  /** 授权码。 */
  readonly code: string;
  /** 与授权请求一致的 redirect_uri。 */
  readonly redirectUri: string;
  /** PKCE verifier。 */
  readonly codeVerifier: string;
  /** 公共客户端无需 secret；机密客户端可给。 */
  readonly clientSecret?: string | undefined;
  /** RFC 8707 resource。 */
  readonly resource?: string | undefined;
  /** fetch 注入。 */
  readonly fetchImpl?: typeof fetch | undefined;
}
