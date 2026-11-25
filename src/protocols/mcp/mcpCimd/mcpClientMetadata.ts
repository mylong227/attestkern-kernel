
/**
 * CIMD（Client ID Metadata Document，OAuth Client ID Metadata Document）解析（2026-10-22）。
 *
 * CIMD：`client_id` 本身是 HTTPS URL，授权服务器拉取该文档获取 redirect_uris 等元数据。
 * 本类只做客户端侧**预检**：URL 必须 https（localhost 开发例外）、文档 `client_id` 必须与 URL
 * 逐字一致、redirect_uri 必须在 `redirect_uris` 内；不做动态注册。
 */
export interface McpClientMetadata {
  /** 客户端标识（URL）。 */
  readonly clientId: string;
  /** 允许的回调地址。 */
  readonly redirectUris: readonly string[];
  /** 客户端名（可选）。 */
  readonly clientName?: string | undefined;
  /** 令牌端点认证方式（可选）。 */
  readonly tokenEndpointAuthMethod?: string | undefined;
  /**
   * OAuth 客户端类型（RFC 7591 `application_type`，2026-07-28 要求客户端注册时显式给出）。
   *
   * - `native`：桌面/CLI 客户端，使用 loopback 或自定义 scheme 回调；
   * - `web`：Web 客户端，回调必须是 HTTPS。
   */
  readonly applicationType?: 'native' | 'web' | undefined;
}
