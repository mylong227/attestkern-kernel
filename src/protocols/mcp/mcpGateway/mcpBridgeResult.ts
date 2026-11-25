
/**
 * @beta
 * 单个服务器的桥接结果。
 */
export interface McpBridgeResult {
  readonly server: string;
  readonly tools: readonly string[];
  readonly error?: string;
}
