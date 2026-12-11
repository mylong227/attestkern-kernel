/**
 * AttestKernel 契约层公开入口。
 *
 * 纪律：这里只导出**类型 / 端口 / 错误**，不导出任何实现（`contracts` 零实现）。
 * 公开面由 `src/index.ts` 统一收口，应用不应直接从这里之外的内部路径导入。
 */
export { AttestError, ErrorCode } from './errors/attestError.ts';

export type { AgentPort } from './ports/runtime/agent/agentPort.ts';
export type { AgentResult } from './ports/runtime/agent/agentResult.ts';
export type { ApprovalDecision } from './ports/runtime/approval/approvalDecision.ts';
export type { ApprovalPort } from './ports/runtime/approval/approvalPort.ts';
export type { ApprovalRequest } from './ports/runtime/approval/approvalRequest.ts';
export type { EscalationPort } from './ports/runtime/escalation/escalationPort.ts';
export type { SandboxPort } from './ports/runtime/sandbox/sandboxPort.ts';
export type { EventPort } from './ports/runtime/eventPort.ts';
export type { SessionEvent } from './ports/runtime/event/sessionEvent.ts';
export type { StoragePort } from './ports/memory/storage/storagePort.ts';
export type { KvPort } from './ports/memory/kv/kvPort.ts';
export type { ToolCall } from './ports/tool/tool/toolCall.ts';
export type { ToolContext } from './ports/tool/tool/toolContext.ts';
export type { ToolDefinition } from './ports/tool/tool/toolDefinition.ts';
export type { ToolPort } from './ports/tool/tool/toolPort.ts';
export type { ToolResult } from './ports/tool/tool/toolResult.ts';
export type { ToolInputSink } from './ports/tool/toolInputSink.ts';
export type {
  ModelMessage,
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelUsage,
} from './ports/model/model.ts';
export { BudgetExceededError, ModelCallError } from './ports/model/model.ts';
export type { AttestConfig } from './ports/config/attestConfig.ts';
export type { ResolvedConfig } from './ports/config/resolvedConfig.ts';
export type { RuntimeLimitsConfig } from './ports/config/runtimeLimits/runtimeLimitsConfig.ts';
export type { AttestRuntime } from './ports/composition/attestRuntime.ts';
