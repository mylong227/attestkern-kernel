import type { HostFacade } from "../../../contracts/ports/host/hostFacade.ts";
import type { McpConnectorPort } from "../../../contracts/ports/mcp/mcpConnectorPort.ts";
import type { McpServerConfig } from "../../../contracts/ports/mcp/mcpServerConfig.ts";
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolRegistryPort } from "../../../contracts/ports/tool/toolRegistryPort.ts";

/**
 * @beta
 * MCP 网关选项。
 */
export interface McpGatewayOptions {
  /**
   * 宿主能力门面（阶段3步骤3.4-c3-g，必填）：环境 / 日志 / ID / 恢复现场 / 挂起请求 / 连接器的统一边。
   * 组合根从 runtime.host 注入，协议层不 import kernel 实现。
   */
  readonly host: HostFacade;
  /** 本端工具注册表（把对端工具登记进工具面；端口见 contracts `ToolRegistryPort`）。 */
  readonly registry: ToolRegistryPort;
  readonly context: ToolContext;
  readonly servers: readonly McpServerConfig[];
  readonly timeoutMs?: number;
  /**
   * 允许连接的服务器白名单（fail-closed）。
   * 非空时只连接白名单内的 server，其余一律拒绝（不发起连接）。
   * 缺省时读 process.env.ATTESTKERN_MCP_ALLOWLIST（逗号分隔）。为空=全部允许。
   */
  readonly allowedServers?: readonly string[];
  /**
   * 连接器端口（2026-10-02 端口化）。
   * 缺省用手写 stdio 连接器（`mcpConnector`）；生产装配注入
   * 「官方 SDK 优先、手写回退」的偏好连接器（src/protocols/mcpBridge），以获得
   * 新版协议协商与 Streamable HTTP 远端（url）服务器支持。
   */
  readonly connector?: McpConnectorPort | undefined;
}
