
/** 认证方式（initialize 响应的 `authMethods` 一项）。 */
export interface AcpAuthMethod {
  /** 方式 id（Client 在 authenticate 中回传）。 */
  readonly id: string;
  /** 展示名称。 */
  readonly name: string;
  /** 可选说明。 */
  readonly description?: string | undefined;
}
