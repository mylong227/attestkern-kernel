/**
 * AttestKernel 公开入口（唯一稳定面）。
 *
 * 一句话：**可嵌入的 agent 内核：可审计、fail-closed、模型中立。**
 *
 * 纪律：
 * - 只导出 `contracts` / `kernel` 内的符号；任何应用层（CLI / Web / Desktop）再导出都不得出现；
 * - 公开面总数 ≤60（`npm run api:check` 机检）；新增导出必须写清「谁会用」；
 * - 内部路径不承诺兼容，应用只应从本入口依赖。
 */
export { API_VERSION } from './contracts/version.ts';
export type { ApiVersion } from './contracts/version.ts';

export { AttestError, BudgetExceededError, ErrorCode, ModelCallError } from './contracts/index.ts';
export type {
  AgentPort,
  AgentResult,
  ApprovalDecision,
  ApprovalPort,
  ApprovalRequest,
  AttestConfig,
  AttestRuntime,
  EscalationPort,
  EventPort,
  KvPort,
  ModelMessage,
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelUsage,
  ResolvedConfig,
  RuntimeLimitsConfig,
  SandboxPort,
  SessionEvent,
  StoragePort,
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolInputSink,
  ToolPort,
  ToolResult,
} from './contracts/index.ts';
export { Agent } from './kernel/composition/agent.ts';
export { Runtime } from './kernel/composition/runtime.ts';
export { ConfigFactory } from './kernel/config/configFactory.ts';
export { AttestHome } from './kernel/util/attestHome.ts';
export { BuiltinDefaults } from './kernel/util/builtinDefaults.ts';
export { MockModel } from './kernel/adapters/model/mockModel.ts';
export { OpenAiCompatibleModel } from './kernel/adapters/model/openAiCompatibleModel.ts';
export type { OpenAiCompatibleConfig } from './kernel/adapters/model/openAiCompatibleModel.ts';
export { AnthropicModel } from './kernel/adapters/model/anthropicModel.ts';
export type { AnthropicModelConfig } from './kernel/adapters/model/anthropicModel.ts';
export { MemoryStorage } from './kernel/adapters/storage/memoryStorage.ts';
export { JsonlStorage } from './kernel/adapters/storage/jsonlStorage.ts';
export { SilentEventPort } from './kernel/adapters/event/silentEventPort.ts';
export { AutoApproval } from './kernel/adapters/approval/autoApproval.ts';
export { DenyApproval } from './kernel/adapters/approval/denyApproval.ts';
export { RuleApproval } from './kernel/adapters/approval/ruleApproval.ts';
export type { RuleApprovalOptions } from './kernel/adapters/approval/ruleApproval.ts';
export { PassthroughSandbox } from './kernel/adapters/sandbox/passthroughSandbox.ts';
export { PolicySandbox } from './kernel/adapters/sandbox/policySandbox.ts';
export type { PolicySandboxOptions } from './kernel/adapters/sandbox/policySandbox.ts';

// M11 一次接入（2026-11-06）：宿主只 import 一个符号就能装配全部宿主侧能力。
// 类型与更细的句柄经 `@attestkern/kernel/embed` 导出（顶层为省出符号位只放函数）。
export { AttestKernel } from './kernel/bootstrap/attestKernel.ts';

// M5 立信（回执链）：顶层只放最小运行时核心 + 核心类型（含 M11 `AttestKernel.create` 共 60/60）；
// 完整面经 @attestkern/kernel/receipts。
export { ReceiptChain } from './kernel/receipts/receiptChain.ts';
export { AuditPacks } from './kernel/receipts/auditPack/auditPacks.ts';
export { JoseReceiptSigner } from './kernel/receipts/anchors/joseSigner/joseReceiptSigner.ts';
export type { ActionReceipt } from './contracts/ports/receipts/actionReceipt.ts';
export type { ReceiptPayload } from './contracts/ports/receipts/receiptPayload.ts';
export type { AuditPack, AuditPackVerdict } from './contracts/ports/receipts/auditPack.ts';
