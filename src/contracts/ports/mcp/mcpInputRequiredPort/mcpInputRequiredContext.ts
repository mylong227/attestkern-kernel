import type { ToolCall } from '../../tool/tool/toolCall.ts';
import type { McpClientCapabilities, McpInputResponses } from "../mcpProtocolTypes.ts";

/**
 * @beta
 * 服务端「需要更多输入」评估上下文（MRTR，2026-07-28）。
 *
 * 每次 `tools/call` 都会先经 live handler 评估：首次调用没有 `inputResponses`；
 * 客户端带 `inputResponses` + `requestState` 重试时，`attempt >= 1` 且两者会被填入。
 * 实现必须**无连接状态**（规范要求协议无状态）；跨调用信息只能放进 `requestState`。
 */
export interface McpInputRequiredContext {
  /** 待执行的工具调用（重试时与首次调用逐字一致；服务端已校验摘要）。 */
  readonly call: ToolCall;
  /** harness 会话 id。 */
  readonly sessionId: string;
  /** 第几次尝试（0 = 首次）。 */
  readonly attempt: number;
  /** 客户端声明的能力（未声明时为空对象；实现不得假设未声明的能力）。 */
  readonly clientCapabilities: McpClientCapabilities;
  /** 是否为 2026-07-28 现代请求（legacy 请求没有每请求能力，实现应回落旧行为）。 */
  readonly modern: boolean;
  /** 客户端回传的输入回答。显式允许的无状态输入仅含白名单字段，不能视作审批。 */
  readonly inputResponses?: McpInputResponses | undefined;
  /** 服务端在上一次 `input_required` 中密封的状态（已验签/验期；仅重试时存在）。 */
  readonly state?: Readonly<Record<string, unknown>> | undefined;
}
