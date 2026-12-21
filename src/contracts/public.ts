/**
 * 过渡契约入口（`@attestkern/kernel/contracts`），仅导出 contracts 层的类型、端口和错误。
 * 优先从顶层 SDK 导入已有契约。存量用法见 docs/API_CONSUMERS.md。
 */
export type { HttpAuthorizationRequest } from './ports/security/httpAuthorizationRequest.ts';
export type { HttpOperation } from './ports/security/httpOperation.ts';
export type { HttpOperationAuthorizer } from './ports/security/httpOperationAuthorizer.ts';
export { AttestError, ErrorCode, type ErrorCodeValue } from './errors/attestError.ts';

export type { AssetPackInstallRequest, AssetPackManifest, AssetPackPort, InstallReport, PackAssetEntry, PackPublisher,
  RegistryMetadata } from './ports/asset.ts';
export { ISOLATION_LEVEL_ORDER, TRUST_TIER_ORDER, type AssetBenchmark, type CapabilityFitness,
  type CapabilityGovernance, type CapabilityLineage, type CapabilityRecord, type CapabilityRegistryPort,
  type CapabilitySchema, type CapabilitySchemaRegistryPort, type EvalContext, type GovernancePatch, type IsolationLevel,
  type SchemaValidation, type TrustTier } from './ports/capability.ts';
export type { AttestRuntime } from './ports/composition/attestRuntime.ts';
export type { FileConfig } from './ports/config/fileConfig.ts';
export type { AttestConfig, UnconfiguredModelInfo } from './ports/config/attestConfig.ts';
export type { RbacConfig, RbacRoleConfig } from './ports/config/rbacConfig.ts';
export type { ResolvedConfig } from './ports/config/resolvedConfig.ts';
export type { HttpLimits } from './ports/config/runtimeLimits/httpLimits.ts';
export type { BrowserLimits } from './ports/config/runtimeLimits/browserLimits.ts';
export type { LspLimits } from './ports/config/runtimeLimits/lspLimits.ts';
export type { MaintenanceLimits } from './ports/config/runtimeLimits/maintenanceLimits.ts';
export type { MediaLimits } from './ports/config/runtimeLimits/mediaLimits.ts';
export type { PreviewLimits } from './ports/config/runtimeLimits/previewLimits.ts';
export type { ResolvedRuntimeLimits } from './ports/config/runtimeLimits/resolvedRuntimeLimits.ts';
export type { RuntimeLimitsConfig } from './ports/config/runtimeLimits/runtimeLimitsConfig.ts';
export type { ToolsLimits } from './ports/config/runtimeLimits/toolsLimits.ts';
export type { McpInputHandler, McpInputRequest, McpInputResponse } from './ports/mcp/mcpInputHandler.ts';
export type { McpInputRequiredContext, McpInputRequiredDecision,
  McpInputRequiredPort } from './ports/mcp/mcpInputRequiredPort.ts';
export type { McpTaskCreateRequest, McpTaskPort, McpTaskRecord, McpTaskStatus } from './ports/mcp/mcpTaskPort.ts';
export type { MediaAnalysisConfig } from './ports/media/mediaAnalysisConfig.ts';
export type { KvPort } from './ports/memory/kv/kvPort.ts';
export type { MemoryFactPatch } from './ports/memory/longTermMemory/memoryFactPatch.ts';
export type { MemoryFact, MemoryProvenance } from './ports/memory/longTermMemory/memoryFact.ts';
export type { LongTermMemoryPort } from './ports/memory/longTermMemory/longTermMemoryPort.ts';
export type { MemoryExtractorPort } from './ports/memory/memoryExtractor/memoryExtractorPort.ts';
export type { SpillHandle } from './ports/memory/spill/spillHandle.ts';
export type { SpillPort } from './ports/memory/spill/spillPort.ts';
export type { StoragePort } from './ports/memory/storage/storagePort.ts';
export type { BudgetDegradeSignal } from './ports/model/budgetDegrade/budgetDegradeSignal.ts';
export { BudgetExceededError, ModelCallError, type ContextCategoryKey, type FileAttachment, type ImageContent,
  type JsonObjectResponseFormat, type JsonSchemaResponseFormat, type ModelContextSnapshot, type ModelMessage,
  type ModelOutput, type ModelPort, type ModelRequest, type ModelResponseFormat, type ModelToolCallRef,
  type ModelToolSpec, type ModelUsage, type RoutePrice, type StreamCallbacks, type TextResponseFormat,
  type ToolInputDelta } from './ports/model/model.ts';
export type { Plugin } from './ports/plugin/plugin.ts';
export type { PluginManifest } from './ports/plugin/pluginManifest.ts';
export type { PluginPermission } from './ports/plugin/pluginPermission.ts';
export type { PluginProfile } from './ports/plugin/pluginProfile.ts';
export type { AgentResult } from './ports/runtime/agent/agentResult.ts';
export type { AgentPort } from './ports/runtime/agent/agentPort.ts';
export type { AgentFactoryPort } from './ports/runtime/agent/agentFactoryPort.ts';
export type { PendingRequest } from './ports/runtime/agent/pendingRequest.ts';
export { PENDING_REQUEST_KINDS, type PendingRequestKind } from './ports/runtime/agent/pendingRequestKind.ts';
export type { ResumeCommand } from './ports/runtime/agent/resumeCommand.ts';
export { RESUME_ACTIONS, type ResumeAction } from './ports/runtime/agent/resumeAction.ts';
export type { ApprovalDecision } from './ports/runtime/approval/approvalDecision.ts';
export type { ApprovalRequest } from './ports/runtime/approval/approvalRequest.ts';
export type { ApprovalPort } from './ports/runtime/approval/approvalPort.ts';
export type { DelegationAuthority } from './ports/runtime/delegation/delegationAuthority.ts';
export type { DelegationProblem } from './ports/runtime/delegation/delegationProblem.ts';
export type { DelegationProblemCode } from './ports/runtime/delegation/delegationProblemCode.ts';
export type { DelegationRevocationPort } from './ports/runtime/delegation/delegationRevocationPort.ts';
export type { DelegationSignature } from './ports/runtime/delegation/delegationSignature.ts';
export type { DelegationToken } from './ports/runtime/delegation/delegationToken.ts';
export type { DelegationTrustSnapshot } from './ports/runtime/delegation/delegationTrustSnapshot.ts';
export type { DelegationTrustStore } from './ports/runtime/delegation/delegationTrustStore.ts';
export type { DelegationUsage } from './ports/runtime/delegation/delegationUsage.ts';
export type { DelegationVerdict } from './ports/runtime/delegation/delegationVerdict.ts';
export type { DelegationVerifierPort } from './ports/runtime/delegation/delegationVerifierPort.ts';
export type { EscalationDecision } from './ports/runtime/escalation/escalationDecision.ts';
export type { EscalationDeniedBy } from './ports/runtime/escalation/escalationDeniedBy.ts';
export type { EscalationRequest } from './ports/runtime/escalation/escalationRequest.ts';
export type { EscalationPort } from './ports/runtime/escalation/escalationPort.ts';
export type { EventType } from './ports/runtime/event/eventType.ts';
export type { SessionEvent } from './ports/runtime/event/sessionEvent.ts';
export type { EventPort } from './ports/runtime/eventPort.ts';
export type { ArchivedCandidate, Candidate, CandidateArchivePort, DiscoveryEngine, EvaluatorPort, EvolutionContext,
  EvolutionController, EvolutionControllerOptions, EvolutionGate, EvolutionSignal, EvolutionSignalKind,
  EvolutionSignalSourcePort, OperatorPort, PromotionLedgerAction, PromotionLedgerEntry, PromotionLedgerPort,
  PromotionLedgerVerifyReport, PromotionRecord, PromotionVerdict, RewardVerdict,
  SkillRestorePlan } from './ports/runtime/evolution.ts';
export type { IsolationPayload } from './ports/runtime/isolation/isolationPayload.ts';
export type { IsolationDenial } from './ports/runtime/isolation/isolationDenial.ts';
export type { IsolationPort } from './ports/runtime/isolation/isolationPort.ts';
export type { IsolationRequest } from './ports/runtime/isolation/isolationRequest.ts';
export type { IsolationResult } from './ports/runtime/isolation/isolationResult.ts';
export type { PlanStatus } from './ports/runtime/plan/planStatus.ts';
export type { PlanStep } from './ports/runtime/plan/planStep.ts';
export type { PlanDraft } from './ports/runtime/plan/planDraft.ts';
export type { PlanState } from './ports/runtime/plan/planState.ts';
export type { PlanPort } from './ports/runtime/plan/planPort.ts';
export type { TelemetryProvenance } from './ports/runtime/runtimeTelemetry/telemetryProvenance.ts';
export type { TelemetryKind } from './ports/runtime/runtimeTelemetry/telemetryKind.ts';
export type { RuntimeObservation } from './ports/runtime/runtimeTelemetry/runtimeObservation.ts';
export type { TelemetryChainReport } from './ports/runtime/runtimeTelemetry/telemetryChainReport.ts';
export type { RuntimeTelemetryInput } from './ports/runtime/runtimeTelemetry/runtimeTelemetryInput.ts';
export type { RuntimeTelemetryPort } from './ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
export type { SandboxActionKind } from './ports/runtime/sandbox/sandboxActionKind.ts';
export type { SandboxDenialCategory } from './ports/runtime/sandbox/sandboxDenialCategory.ts';
export type { SandboxAction } from './ports/runtime/sandbox/sandboxAction.ts';
export type { SandboxDecision } from './ports/runtime/sandbox/sandboxDecision.ts';
export type { SandboxPort } from './ports/runtime/sandbox/sandboxPort.ts';
export { TODO_STATUSES, type TodoStatus } from './ports/runtime/todo/todoStatus.ts';
export type { TodoItem } from './ports/runtime/todo/todoItem.ts';
export type { TodoPort } from './ports/runtime/todo/todoPort.ts';
export type { ToolParametersSchema } from './ports/tool/tool/toolParametersSchema.ts';
export type { ToolDefinition } from './ports/tool/tool/toolDefinition.ts';
export type { ToolCall } from './ports/tool/tool/toolCall.ts';
export { TOOL_ERROR_CODES, type ToolResult } from './ports/tool/tool/toolResult.ts';
export type { ToolContext } from './ports/tool/tool/toolContext.ts';
export type { ToolPort } from './ports/tool/tool/toolPort.ts';

export type { GraphSummary } from './ports/autonomy/graphSummary.ts';
export type { CapabilityConfig } from './ports/config/capabilityConfig.ts';
export type { CapabilityStack } from './ports/config/capabilityStack.ts';
export type { DecisionEngineConfig } from './ports/config/decisionEngineConfig.ts';
export type { DecisionKind } from './ports/decision/decisionEngine/decisionKind.ts';
export type { DecisionQuestion } from './ports/decision/decisionEngine/decisionQuestion.ts';
export type { DecisionAnswer } from './ports/decision/decisionEngine/decisionAnswer.ts';
export type { DecisionRequest } from './ports/decision/decisionEngine/decisionRequest.ts';
export type { DecisionResponse } from './ports/decision/decisionEngine/decisionResponse.ts';
export type { DecisionEngine } from './ports/decision/decisionEngine/decisionEngine.ts';
export type { VaultPort } from './ports/memory/vault/vaultPort.ts';
export { MODEL_ADAPTER_IDS } from './ports/model/modelAdapterId/modelAdapterIds.ts';
export type { ModelAdapterId } from './ports/model/modelAdapterId/modelAdapterId.ts';
export type { ProviderAdapterId } from './ports/model/modelAdapterId/providerAdapterId.ts';
export type { ApplyProfileResult } from './ports/plugin/applyProfileResult.ts';
export type { SandboxCapabilityEntry } from './ports/runtime/sandbox/sandboxCapabilityEntry.ts';
export type { MoireMeta } from './ports/skill/moireMeta.ts';
export type { MoireOptions } from './ports/skill/moireOptions.ts';
export type { SkillPort } from './ports/runtime/skill/skillPort.ts';
export { SAFE_MODES, type SafeMode } from './ports/runtime/supervisor/safeMode.ts';
export type { HealthEntry } from './ports/runtime/supervisor/healthEntry.ts';
export type { HealthSnapshot } from './ports/runtime/supervisor/healthSnapshot.ts';
export type { AuditSinkLike } from './ports/runtime/supervisor/auditSinkLike.ts';
export type { SupervisorOptions } from './ports/runtime/supervisor/supervisorOptions.ts';
export type { SupervisorPort } from './ports/runtime/supervisor/supervisorPort.ts';
export type { ToolApprovalEvent, ToolGatePort } from './ports/runtime/toolGatePort.ts';
export type { AskOption } from './ports/runtime/userResponder/askOption.ts';
export type { AskQuestion } from './ports/runtime/userResponder/askQuestion.ts';
export type { AskAnswer } from './ports/runtime/userResponder/askAnswer.ts';
export type { AskContext } from './ports/runtime/userResponder/askContext.ts';
export type { UserResponder } from './ports/runtime/userResponder/userResponder.ts';
export { CONTENT_TRUST_TIERS, type ContentTrustTier } from './ports/security/trustTier.ts';
export type { AuditEvent } from './ports/server/auditEvent.ts';
export type { RpcMessage } from './ports/server/rpcMessage.ts';
export type { RpcRequest } from './ports/server/rpcRequest.ts';
export type { SdkSocket } from './ports/server/sdkSocket.ts';
export type { Transport } from './ports/server/transport.ts';
export type { SubagentPortsShape } from './ports/subagent/subagentPortsShape.ts';
export type { SubagentTreePort } from './ports/subagent/subagentTreePort.ts';
export type { TraceEntry } from './ports/telemetry/traceIntrospection/traceEntry.ts';
export type { TraceFilter } from './ports/telemetry/traceIntrospection/traceFilter.ts';
export type { TraceReadRequest } from './ports/telemetry/traceIntrospection/traceReadRequest.ts';
export type { TraceReadResult } from './ports/telemetry/traceIntrospection/traceReadResult.ts';
export type { ExtraTool } from './ports/tool/extraTool.ts';
export type { LspPosition } from './ports/tool/lsp/lspPosition.ts';
export type { LspRange } from './ports/tool/lsp/lspRange.ts';
export type { LspLocation } from './ports/tool/lsp/lspLocation.ts';
export type { LspDiagnosticSeverity } from './ports/tool/lsp/lspDiagnosticSeverity.ts';
export type { LspDiagnostic } from './ports/tool/lsp/lspDiagnostic.ts';
export type { LspDiagnosticReport } from './ports/tool/lsp/lspDiagnosticReport.ts';
export type { LspServerConfig } from './ports/tool/lsp/lspServerConfig.ts';
export type { LspSymbolKind } from './ports/tool/lsp/lspSymbolKind.ts';
export type { LspSymbol } from './ports/tool/lsp/lspSymbol.ts';
export type { LspWorkspaceSymbol } from './ports/tool/lsp/lspWorkspaceSymbol.ts';
export type { LspTextEdit } from './ports/tool/lsp/lspTextEdit.ts';
export type { LspCodeAction } from './ports/tool/lsp/lspCodeAction.ts';
export type { LspPort } from './ports/tool/lsp/lspPort.ts';
export type { ToolHandler } from './ports/tool/toolHandler.ts';
export type { ToolInputSink } from './ports/tool/toolInputSink.ts';
export type { Spectrum } from './ports/util/spectrum.ts';

export type { TextCodec } from './ports/memory/textCodec.ts';
