import type { McpConnectorPort } from "../../../../contracts/ports/mcp/mcpConnectorPort.ts";

/** 依赖注入（可测试性：单测注入假连接器验证三条路径）。 */
export interface SdkPreferredMcpConnectorDeps {
  /** SDK 连接器（缺省真实 {@link SdkMcpConnector}）。 */
  readonly sdk?: McpConnectorPort | undefined;
  /** 手写回退连接器（缺省组合根单例 `mcpConnector`）。 */
  readonly fallback?: McpConnectorPort | undefined;
  /** 回退提示输出通道（缺省 stderr；测试注入收集器断言不静默）。 */
  readonly write?: ((text: string) => void) | undefined;
}
