
/** 认证能力（`auth.logout` 为空对象表示 logout 可用）。 */
export interface AcpAgentAuthCapabilities {
  /** logout 可用。 */
  readonly logout?: Record<string, never>;
}
