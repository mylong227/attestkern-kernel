import type { HostFacade } from "../../../contracts/ports/host/hostFacade.ts";
import { type McpSdkProbeResult } from "../mcpSdkProbe.ts";
import type { McpServeOptions } from "./mcpServeOptions.ts";
import type { SdkMcpServerFactory } from "./sdkMcpServerFactory.ts";

/** serve 依赖（可注入以便单测）。 */
export interface McpServeDeps {
  /**
   * 宿主能力门面（阶段3步骤3.4-c3-f）：协议层读 env / 记日志 / 构造内置 McpServer 的统一边。
   * 组合根注入；缺省走 fail-closed（需要内核能力时拒绝，不静默退回直连 kernel 实现）。
   */
  readonly host?: HostFacade | undefined;
  /** SDK 可用性探测（缺省 {@link McpSdkProbe.check}）。 */
  readonly probe?: (() => Promise<McpSdkProbeResult>) | undefined;
  /** SDK 服务端启动器（缺省用 {@link SdkMcpServerAdapter} + StdioServerTransport）。 */
  readonly createSdkServer?: SdkMcpServerFactory | undefined;
  /** 手写回退服务器构造器（缺省真实 {@link McpServer}，走 stdio）。 */
  readonly createFallbackServer?: ((options: McpServeOptions) => void) | undefined;
  /** 提示输出通道（缺省 stderr，避开 stdout 的 MCP 协议通道）。 */
  readonly write?: ((text: string) => void) | undefined;
}
