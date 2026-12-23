/**
 * 适配器过渡入口（`@attestkern/kernel/adapters`）。
 * 默认适配器优先从顶层 SDK 导入。模型注册接口见 docs/API_CONSUMERS.md。
 */
export type { ApprovalRuleDecision } from './contracts/ports/approval/approvalRuleDecision.ts';
export type { ApprovalRule } from './contracts/ports/approval/approvalRule.ts';
export { AskApproval, type AskApprovalOptions } from './kernel/adapters/approval/askApproval.ts';
export { AutoApproval } from './kernel/adapters/approval/autoApproval.ts';
export { BUILTIN_APPROVAL_RULES } from './kernel/adapters/approval/builtinApprovalRules.ts';
export { DenyApproval } from './kernel/adapters/approval/denyApproval.ts';
export { GuardianApproval } from './kernel/adapters/approval/guardianApproval.ts';
export type { GuardianApprovalOptions, GuardianPreAllowRule } from './kernel/adapters/approval/guardianApproval.ts';
export { PLAN_ALLOWED_TOOLS, PlanApproval, type PlanApprovalOptions } from './kernel/adapters/approval/planApproval.ts';
export { RuleApproval, type RuleApprovalOptions } from './kernel/adapters/approval/ruleApproval.ts';
export { AskEscalation, type AskEscalationOptions } from './kernel/adapters/escalation/askEscalation.ts';
export { AutoEscalation, type AutoEscalationOptions } from './kernel/adapters/escalation/autoEscalation.ts';
export { DenyEscalation } from './kernel/adapters/escalation/denyEscalation.ts';
export { CompositeEventPort } from './kernel/adapters/event/compositeEventPort.ts';
export { ConsoleEventPort } from './kernel/adapters/event/consoleEventPort.ts';
export { SilentEventPort } from './kernel/adapters/event/silentEventPort.ts';
export { Ed25519AgentIdentity, KEY_DERIVATION_CONTEXT } from './kernel/adapters/identity/ed25519AgentIdentity.ts';
export { JsonFileKv } from './kernel/adapters/kv/jsonFileKv.ts';
export { MemoryKv } from './kernel/adapters/kv/memoryKv.ts';
export { SqliteKv } from './kernel/adapters/kv/sqliteKv.ts';
export { CompositeLiveView } from './kernel/adapters/live/compositeLiveView.ts';
export { ConsoleLiveView } from './kernel/adapters/live/consoleLiveView.ts';
export { McpServeRunner, type McpServeDeps, type McpServeOptions, type McpServeProtocolChoice, type McpServeResult,
  type SdkMcpServerFactory } from './protocols/mcpBridge/mcpServeRunner.ts';
export { BudgetedModel } from './kernel/adapters/model/budgetedModel.ts';
export { CostBudget, DEFAULT_SOFT_RATIO } from './kernel/adapters/model/costBudget.ts';
export type { BudgetSnapshot, CostBudgetPort } from './kernel/adapters/model/costBudget.ts';
export { LlamaCppModel, type LlamaCppConfig } from './kernel/adapters/model/llamaCppModel.ts';
export { MockModel } from './kernel/adapters/model/mockModel.ts';
export { createModelAdapterRegistry, ModelAdapterRegistry, MOCK_ADAPTER_ID } from './kernel/adapters/model/modelAdapterRegistry.ts';
export type { ModelAdapterConfig, ModelAdapterSpec } from './kernel/adapters/model/modelAdapterRegistry.ts';
export { ModelCapabilityProbe } from './kernel/adapters/model/modelCapabilityProbe.ts';
export type { ModelCapabilityCard, ModelProbeOutcome } from './kernel/adapters/model/modelCapabilityProbe.ts';
export { DEFAULT_REQUEST_TIMEOUT_MS, OpenAiCompatibleModel, REQUEST_TIMEOUT_ENV_KEY,
  type OpenAiCompatibleConfig } from './kernel/adapters/model/openAiCompatibleModel.ts';
export { ResponsesModel, type ResponsesConfig } from './kernel/adapters/model/responsesModel.ts';
export { DEFAULT_RETRY_POLICY, RetryingModel } from './kernel/adapters/model/retryingModel.ts';
export type { DelayFn, RetryPolicy } from './kernel/adapters/model/retryingModel.ts';
export { DEFAULT_FALLBACK_PRICE, DEFAULT_ROUTE_PRICING, PRICE_SOURCES, RoutePricing, UNPRICED_DEFAULT_FAMILIES,
  type PriceResolution, type PriceSource, type UnpricedDefault } from './kernel/adapters/model/routePricing.ts';
export { DangerousCommands, dangerousCommands } from './kernel/adapters/sandbox/dangerousCommands.ts';
export { EgressBlockedError, NetworkEgressGuard } from './kernel/adapters/sandbox/networkEgressGuard.ts';
export type { NetworkEgressOptions } from './kernel/adapters/sandbox/networkEgressGuard.ts';
export { PassthroughSandbox } from './kernel/adapters/sandbox/passthroughSandbox.ts';
export { SandboxCapabilityTable, type SandboxCapabilityEntry,
  type SandboxCapabilityInput } from './kernel/adapters/sandbox/sandboxCapabilityTable.ts';
export { SandboxManager, type SandboxProfile } from './kernel/adapters/sandbox/sandboxManager.ts';
export { DEFAULT_SPILL_MAX_BYTES, DEFAULT_SPILL_MAX_FILES, FileSpill } from './kernel/adapters/spill/fileSpill.ts';
export type { FileSpillOptions } from './kernel/adapters/spill/fileSpill.ts';
export { DEFAULT_MEMORY_SPILL_MAX_BYTES, MemorySpill } from './kernel/adapters/spill/memorySpill.ts';
export type { MemorySpillOptions } from './kernel/adapters/spill/memorySpill.ts';
export { EncryptedStorage } from './kernel/adapters/storage/encryptedStorage.ts';
export { JsonlStorage } from './kernel/adapters/storage/jsonlStorage.ts';
export { MemoryStorage } from './kernel/adapters/storage/memoryStorage.ts';
export { SqliteStorage } from './kernel/adapters/storage/sqliteStorage.ts';
export { JsonlRuntimeTelemetry } from './kernel/governance/telemetry/jsonlRuntimeTelemetry.ts';
export type { JsonlRuntimeTelemetryOptions } from './kernel/governance/telemetry/jsonlRuntimeTelemetry.ts';
export { ReadonlyTraceReader } from './kernel/adapters/telemetry/readonlyTraceReader.ts';
export { SessionEventReader, type SessionEventReaderPort } from './kernel/adapters/telemetry/sessionEventReader.ts';
export { CodeExecutorTool, type CodeExecutorOptions } from './kernel/adapters/tool/code/codeExecutorTool.ts';
export { CodeInterpreter } from './kernel/adapters/tool/code/codeInterpreter.ts';
export type { CodeInterpreterDeps, CodeRunResult } from './kernel/adapters/tool/code/codeInterpreter.ts';
export { SpillReadTool } from './kernel/adapters/tool/meta/spillReadTool.ts';
export { RegistryToolPort } from './kernel/adapters/tool/registryToolPort.ts';
export { DelegateTool } from './kernel/autonomy/tools/workflow/delegateTool.ts';
export { DefaultUserResponder } from './kernel/adapters/user/defaultUserResponder.ts';
export { CryptoVault } from './kernel/adapters/vault/cryptoVault.ts';
export { EnvVault } from './kernel/adapters/vault/envVault.ts';
export { RekorV2AnchorAdapter } from './kernel/adapters/receipts/rekorV2AnchorAdapter.ts';
export { GitWorkspaceSnapshot } from './kernel/adapters/workspace/gitWorkspaceSnapshot.ts';
export type { GitWorkspaceSnapshotOptions } from './kernel/adapters/workspace/gitWorkspaceSnapshot.ts';

export { AesGcmTextCodec } from './kernel/adapters/memory/aesGcmTextCodec.ts';
export type { TextCodec } from './contracts/ports/memory/textCodec.ts';
