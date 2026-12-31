import type { ToolGatePort } from '../runtime/toolGatePort.ts';
import type { ToolCall } from '../tool/tool/toolCall.ts';
import type { ToolResult } from '../tool/tool/toolResult.ts';
import type { McpCompletionPort } from './mcpServerOptions/mcpCompletionPort.ts';
import type { McpServerContent } from './mcpServerOptions/mcpServerContent.ts';
import type { HostFacade } from '../host/hostFacade.ts';
import type { Transport } from '../server/transport.ts';
import type { SkillRegistryPort } from '../skill/skillRegistryPort.ts';
import type { ToolContext } from '../tool/tool/toolContext.ts';
import type { ToolPort } from '../tool/tool/toolPort.ts';
import type { McpCtaPort } from './mcpCtaPort.ts';
import type { McpInputRequiredPort } from './mcpInputRequiredPort.ts';
import type { McpToolObserverPort } from './mcpToolObserverPort.ts';
export type {
  McpToolDecisionObservation,
  McpToolExecutionObservation,
  McpToolObserverPort,
} from './mcpToolObserverPort.ts';
import type {
McpServerInfo
} from './mcpProtocolTypes.ts';
import type { ResourcePort } from "./mcpServerOptions/resourcePort.ts";
import type { McpTaskPort } from './mcpTaskPort.ts';
export type { McpCacheOptions } from "./mcpServerOptions/mcpCacheOptions.ts";
export type { PromptPort } from "./mcpServerOptions/promptPort.ts";
export type { ResourcePort } from "./mcpServerOptions/resourcePort.ts";

import type { PromptPort } from "./mcpServerOptions/promptPort.ts";

import type { McpCacheOptions } from "./mcpServerOptions/mcpCacheOptions.ts";

/**
 * @beta
 * MCP 服务端选项。
 *
 * `gate` 引用 ports 层 `ToolGatePort`（审批 + 沙箱）；2026-07-28 的 MRTR 由独立的
 * {@link McpInputRequiredPort} 表达——它是「需要人机输入」的 live handler，先于门禁评估，
 * 以便审批/`ask_user` 型工具走 `input_required` 往返而不是直接拒绝。
 */
export interface McpServerOptions {
  /** 宿主能力门面（阶段3步骤3.4-c3-f，必填）：日志/环境等能力经此注入，协议层不 import kernel 实现。 */
  readonly host: HostFacade;
  readonly transport: Transport;
  readonly tools: ToolPort;
  readonly context: ToolContext;
  readonly serverInfo?: McpServerInfo | undefined;
  /** 可选门禁：注入后外部 MCP 调用同样过审批 + 沙箱。 */
  readonly gate?: ToolGatePort | undefined;
  /** 可选资源后端：注入后服务端应答 resources/*。 */
  readonly resources?: ResourcePort | undefined;
  /** 可选提示模板后端：注入后服务端应答 prompts/*。 */
  readonly prompts?: PromptPort | undefined;
  readonly completions?: McpCompletionPort | undefined;
  /** 只投影已过门禁且成功的工具结果。未返回内容块时沿用文本输出。 */
  readonly toolContent?: ((call: ToolCall, result: ToolResult) => readonly McpServerContent[] | undefined) | undefined;
  /**
   * 可选技能后端（MCP Skills 扩展 `io.modelcontextprotocol/skills`）：注入后应答
   * `skills/list` / `skills/get` 并在 `server/discover` 声明扩展；缺省不声明（不伪造能力）。
   */
  readonly skills?: SkillRegistryPort | undefined;
  /**
   * 可选任务端口（MCP Tasks 扩展 `io.modelcontextprotocol/tasks`）：注入后异步工具
   * 返回 `resultType:"task"`，并注册 `tasks/get` / `tasks/update` / `tasks/cancel`。
   */
  readonly tasks?: McpTaskPort | undefined;
  /**
   * 可选 CTA 端口：注入后 `tools/call` 会校验 `_meta.ctxIsolation`，失败即拒。
   * 缺省不检查（零行为变更）。
   */
  readonly cta?: McpCtaPort | undefined;
  /**
   * 可选**裁决/结果观察者**（R4/p03-4）：注入后每次 `tools/call` 的门禁裁决与真实执行都会
   * 被观察（写入会话事件流 + 审计链，由组合根用 runtime 的 recorder/audit 实现）。
   *
   * 缺省 undefined = **保持旧行为**：外部客户端的工具执行不落 `tool_call`/`tool_result`，
   * 审计链也没有对应 decision 记录（这条缺口是已知侧门，装配方应显式注入观察者）。
   */
  readonly toolObserver?: McpToolObserverPort | undefined;
  /** 可缓存结果的 TTL/范围（缺省保守默认值）。 */
  readonly cache?: McpCacheOptions | undefined;
  /** 官方扩展协商位（缺省空对象；只声明真正实现的扩展）。 */
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined;
  /** MRTR live handler（缺省不产生 `input_required`，行为与旧版一致）。 */
  readonly inputRequired?: McpInputRequiredPort | undefined;
  /**
   * `requestState` 的 HMAC 密钥（缺省每次进程启动随机生成）。
   *
   * 多实例部署时必须显式给同一个密钥，否则实例 A 密封的状态在实例 B 验签失败
   * （fail-closed，会拒绝重试——符合安全预期，但功能不可用）。
   */
  readonly requestStateSecret?: string | undefined;
  /** `requestState` 有效期（毫秒，默认 5 分钟）。 */
  readonly requestStateTtlMs?: number | undefined;
  /** 并发订阅上限（默认 64；超限 fail-closed，拒绝新 listen）。 */
  readonly maxSubscriptions?: number | undefined;
  /** 是否在结果 `_meta` 中回传 OTel trace 上下文（默认 true）。 */
  readonly tracePropagation?: boolean | undefined;
}
