/**
 * OmniKernel 契约层公开入口。
 *
 * 纪律：这里只导出**类型 / 端口 / 错误**，不导出任何实现（`contracts` 零实现）。
 * 公开面由 `src/index.ts` 统一收口，应用不应直接从这里之外的内部路径导入。
 */
export { OmniError, ErrorCode } from './errors/omniError.ts';

export type { AgentPort, AgentResult } from './ports/runtime/agent.ts';
export type {
  ApprovalDecision,
  ApprovalPort,
  ApprovalRequest,
} from './ports/runtime/approval.ts';
export type { EscalationPort } from './ports/runtime/escalation.ts';
export type { SandboxPort } from './ports/runtime/sandbox.ts';
export type { EventPort } from './ports/runtime/eventPort.ts';
export type { SessionEvent } from './ports/runtime/event.ts';
export type { StoragePort } from './ports/memory/storage.ts';
export type { KvPort } from './ports/memory/kv.ts';
export type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolPort,
  ToolResult,
} from './ports/tool/tool.ts';
export type { ToolInputSink } from './ports/tool/toolInputSink.ts';
export type {
  ModelMessage,
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelUsage,
} from './ports/model/model.ts';
export { BudgetExceededError, ModelCallError } from './ports/model/model.ts';
export type { OmniHarnessConfig } from './ports/config/omniHarnessConfig.ts';
export type { ResolvedConfig } from './ports/config/resolvedConfig.ts';
export type { RuntimeLimitsConfig } from './ports/config/runtimeLimits.ts';
export type { OmniHarnessRuntime } from './ports/composition/omniHarnessRuntime.ts';
