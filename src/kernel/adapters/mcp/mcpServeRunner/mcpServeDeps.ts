import { type McpSdkProbeResult } from "../mcpSdkProbe.ts";
import type { McpServeOptions } from "./mcpServeOptions.ts";
import type { SdkMcpServerFactory } from "./sdkMcpServerFactory.ts";

/** serve 依赖（可注入以便单测）。 */
export interface McpServeDeps {
  /** SDK 可用性探测（缺省 {@link McpSdkProbe.check}）。 */
  readonly probe?: (() => Promise<McpSdkProbeResult>) | undefined;
  /** SDK 服务端启动器（缺省用 {@link SdkMcpServerAdapter} + StdioServerTransport）。 */
  readonly createSdkServer?: SdkMcpServerFactory | undefined;
  /** 手写回退服务器构造器（缺省真实 {@link McpServer}，走 stdio）。 */
  readonly createFallbackServer?: ((options: McpServeOptions) => void) | undefined;
  /** 提示输出通道（缺省 stderr，避开 stdout 的 MCP 协议通道）。 */
  readonly write?: ((text: string) => void) | undefined;
}
