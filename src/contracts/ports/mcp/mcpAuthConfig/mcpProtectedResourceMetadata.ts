
/** RFC 9728 受保护资源元数据（只建模本仓用到的字段）。 */
export interface McpProtectedResourceMetadata {
  /** 资源标识。 */
  readonly resource: string;
  /** 授权服务器 issuer 列表。 */
  readonly authorizationServers: readonly string[];
  /** 支持的 scope。 */
  readonly scopesSupported?: readonly string[];
  /** 原始元数据（保留未知字段）。 */
  readonly raw: unknown;
}
