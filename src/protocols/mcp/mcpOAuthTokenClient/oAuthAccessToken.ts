
/** 令牌结果（只保留本仓需要的字段）。 */
export interface OAuthAccessToken {
  /** 访问令牌。 */
  readonly accessToken: string;
  /** 绝对过期时间（毫秒；无 expires_in 时为 now + 5min）。 */
  readonly expiresAt: number;
  /** 令牌类型（通常 Bearer）。 */
  readonly tokenType: string;
  /** 可选刷新令牌。 */
  readonly refreshToken?: string | undefined;
}
