import type { McpConnectorPort } from "../../../contracts/ports/mcp/mcpConnectorPort.ts";
import type { McpCtaContextPort } from "../../../contracts/ports/mcp/mcpCtaContextPort.ts";
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';

/** 桥接选项。 */
export interface McpServersBridgeOptions {
  /** 连接器覆盖（测试注入假连接器；缺省 SDK 优先/手写回退连接器——支持远端 url + auth + v2 协商）。 */
  readonly connector?: McpConnectorPort | undefined;
  /** 每服务器连接/请求超时（毫秒）。 */
  readonly timeoutMs?: number | undefined;
  /** 允许的服务器白名单（fail-closed；缺省读环境变量/全允许）。 */
  readonly allowedServers?: readonly string[] | undefined;
  /** 工具上下文（缺省 `{sessionId:'mcp-servers', workspaceRoot: runtime.config.workspaceRoot}`）。 */
  readonly context?: ToolContext | undefined;
  /** CTA 请求上下文端口（阶段3步骤3.4-c3-e）：`startFromRuntime` 由 runtime 注入；缺省 no-op 直连。 */
  readonly ctaContext?: McpCtaContextPort | undefined;
}
