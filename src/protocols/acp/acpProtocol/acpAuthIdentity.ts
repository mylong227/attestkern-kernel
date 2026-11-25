
/** 认证成功后的身份（记录在连接与活跃会话上）。 */
export interface AcpAuthIdentity {
  /** 认证方式 id。 */
  readonly methodId: string;
  /** 主体标识（用户名 / 租户 / 凭据 id，由认证端口给出）。 */
  readonly subject: string;
  /** 可选展示名。 */
  readonly displayName?: string | undefined;
}
