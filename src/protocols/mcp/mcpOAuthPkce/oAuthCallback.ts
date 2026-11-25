
/** 回调解析结果。 */
export interface OAuthCallback {
  readonly code?: string | undefined;
  readonly state?: string | undefined;
  readonly error?: string | undefined;
  readonly errorDescription?: string | undefined;
  /** 授权服务器签发者（RFC 9207；存在时客户端 MUST 与记录的 issuer 比对）。 */
  readonly iss?: string | undefined;
}
