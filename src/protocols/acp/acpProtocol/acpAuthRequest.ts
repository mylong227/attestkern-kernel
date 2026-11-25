
/** authenticate 请求中本端可校验的载荷。 */
export interface AcpAuthRequest {
  /** 由 initialize 通告的认证方式 id。 */
  readonly methodId: string;
  /**
   * 凭据（ACP 基线未定义该字段；本端把 Client 传来的 `params.token` 原样交给认证端口）。
   *
   * 凭据**从不**写死在代码里：由注入的 `AcpAuthenticator` 决定校验方式；
   * 缺省没有认证端口时 authenticate 一律拒绝。
   */
  readonly token?: string | undefined;
}
