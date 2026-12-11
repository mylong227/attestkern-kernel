import type { McpCtaPort } from "../../../../contracts/ports/mcp/mcpCtaPort.ts";
import type { McpInputRequiredPort } from "../../../../contracts/ports/mcp/mcpInputRequiredPort.ts";
import type { McpTaskPort } from "../../../../contracts/ports/mcp/mcpTaskPort.ts";
import type { SkillRegistryPort } from "../../../../contracts/ports/skill/skillRegistryPort.ts";
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolPort } from '../../../../contracts/ports/tool/tool/toolPort.ts';
import { type ToolGateLike } from "../gatedToolPort.ts";
import { type SdkServerInfo } from "../sdkMcpServerAdapter.ts";
import type { FallbackGate } from "./fallbackGate.ts";
import type { McpServeProtocolChoice } from "./mcpServeProtocolChoice.ts";

/** serve 选项（工具集 + 门禁 + 元数据）。 */
export interface McpServeOptions {
  /** 工具端口（harness 工具集）；SDK 路径会在其上包一层门禁。 */
  readonly tools: ToolPort;
  /**
   * 手写回退路径使用的工具端口（缺省同 `tools`）。
   *
   * 之所以可分开：手写 `McpServer` 自己就吃 `ToolGate`（它位于 src/mcp，可直接依赖 core），
   * 而适配器层不许 adapters→core——于是 SDK 路径用 {@link GatedToolPort} 包装，
   * 回退路径把原始工具端口 + 门禁一起交给手写实现。两条路径的门禁语义因此都不丢。
   */
  readonly fallbackTools?: ToolPort | undefined;
  /** 手写回退路径使用的门禁（类型取自手写 `McpServer` 的选项，宿主传入真实 `ToolGate`）。 */
  readonly fallbackGate?: FallbackGate;
  /** 工具执行上下文（会话 id 与工作区根）。 */
  readonly context: ToolContext;
  /**
   * 审批 + 沙箱门禁（**必填**）：SDK 路径据此包装工具端口，回退路径由手写实现消费。
   *
   * 2026-12-11 收口：旧类型允许缺省，缺省即「不设门禁的直通」——外部 MCP 客户端因此可
   * 绕过审批/沙箱。现在缺省不可表达；运行期缺失由 `McpServeRunner` 以 CONFIG_ERROR 拒绝起服务。
   */
  readonly gate: ToolGateLike;
  /** 对外上报的服务器元数据。 */
  readonly serverInfo?: SdkServerInfo | undefined;
  /** 协议栈偏好（缺省 auto；也可经 `ATTESTKERN_MCP_SERVE_PROTOCOL` 覆盖）。注入 skills/tasks/cta/inputRequired 时强制内置 v2。 */
  readonly protocol?: McpServeProtocolChoice | undefined;
  /** MRTR live handler（仅内置实现消费；SDK 不支持 2026-07-28 MRTR）。 */
  readonly inputRequired?: McpInputRequiredPort | undefined;
  /** 技能后端（MCP Skills 扩展；仅内置实现消费）。 */
  readonly skills?: SkillRegistryPort | undefined;
  /** 任务后端（MCP Tasks 扩展；仅内置实现消费）。 */
  readonly tasks?: McpTaskPort | undefined;
  /** CTA 校验端口（仅内置实现消费）。 */
  readonly cta?: McpCtaPort | undefined;
}
