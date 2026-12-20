import type { HostFacade } from "../../../contracts/ports/host/hostFacade.ts";
import type { McpConnectorPort } from "../../../contracts/ports/mcp/mcpConnectorPort.ts";
import type { McpCtaContextPort } from "../../../contracts/ports/mcp/mcpCtaContextPort.ts";

/** 依赖注入（可测试性：单测注入假连接器验证三条路径）。 */
export interface SdkPreferredMcpConnectorDeps {
  /** SDK 连接器（缺省真实 {@link SdkMcpConnector}）。 */
  readonly sdk?: McpConnectorPort | undefined;
  /** 手写回退连接器（缺省由组合根注入的宿主能力门面构造 {@link McpConnector}）。 */
  readonly fallback?: McpConnectorPort | undefined;
  /** 宿主能力门面（阶段3步骤3.4-c3-g）：手写回退连接器需要 env/传输/日志/恢复现场/挂起请求。 */
  readonly host?: HostFacade | undefined;
  /** 回退提示输出通道（缺省 stderr；测试注入收集器断言不静默）。 */
  readonly write?: ((text: string) => void) | undefined;
  /** CTA 请求上下文端口（阶段3步骤3.4-c3-e）：组合根注入，透传给 SDK连接器（缺省 no-op 直连）。 */
  readonly ctaContext?: McpCtaContextPort | undefined;
}
