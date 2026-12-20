/**
 * 可选适配器语义桶（`@attestkern/kernel/adapters`）。
 *
 * 仅再导出公开的 adapters 模块，内部实现细节不构成承诺。
 */
export type { ApprovalRuleDecision } from './contracts/ports/approval/approvalRuleDecision.ts';
export type { ApprovalRule } from './contracts/ports/approval/approvalRule.ts';
export * from './kernel/adapters/approval/askApproval.ts';
export * from './kernel/adapters/approval/autoApproval.ts';
export * from './kernel/adapters/approval/builtinApprovalRules.ts';
export * from './kernel/adapters/approval/denyApproval.ts';
export * from './kernel/adapters/approval/guardianApproval.ts';
export * from './kernel/adapters/approval/planApproval.ts';
export * from './kernel/adapters/approval/ruleApproval.ts';
export * from './kernel/adapters/escalation/askEscalation.ts';
export * from './kernel/adapters/escalation/autoEscalation.ts';
export * from './kernel/adapters/escalation/denyEscalation.ts';
export * from './kernel/adapters/event/compositeEventPort.ts';
export * from './kernel/adapters/event/consoleEventPort.ts';
export * from './kernel/adapters/event/silentEventPort.ts';
export * from './kernel/adapters/identity/ed25519AgentIdentity.ts';
export * from './kernel/adapters/kv/jsonFileKv.ts';
export * from './kernel/adapters/kv/memoryKv.ts';
export * from './kernel/adapters/kv/sqliteKv.ts';
export * from './kernel/adapters/live/compositeLiveView.ts';
export * from './kernel/adapters/live/consoleLiveView.ts';
export * from './protocols/mcpBridge/mcpServeRunner.ts';
export * from './kernel/adapters/model/budgetedModel.ts';
export * from './kernel/adapters/model/costBudget.ts';
export * from './kernel/adapters/model/llamaCppModel.ts';
export * from './kernel/adapters/model/mockModel.ts';
export * from './kernel/adapters/model/modelAdapterRegistry.ts';
export * from './kernel/adapters/model/modelCapabilityProbe.ts';
export * from './kernel/adapters/model/openAiCompatibleModel.ts';
export * from './kernel/adapters/model/responsesModel.ts';
export * from './kernel/adapters/model/retryingModel.ts';
export * from './kernel/adapters/model/routePricing.ts';
export * from './kernel/adapters/sandbox/dangerousCommands.ts';
export * from './kernel/adapters/sandbox/networkEgressGuard.ts';
export * from './kernel/adapters/sandbox/passthroughSandbox.ts';
export * from './kernel/adapters/sandbox/sandboxCapabilityTable.ts';
export * from './kernel/adapters/sandbox/sandboxManager.ts';
export * from './kernel/adapters/spill/fileSpill.ts';
export * from './kernel/adapters/spill/memorySpill.ts';
export { EncryptedStorage } from './kernel/adapters/storage/encryptedStorage.ts';
export * from './kernel/adapters/storage/jsonlStorage.ts';
export * from './kernel/adapters/storage/memoryStorage.ts';
export * from './kernel/adapters/storage/sqliteStorage.ts';
export * from './kernel/adapters/telemetry/jsonlRuntimeTelemetry.ts';
export * from './kernel/adapters/telemetry/readonlyTraceReader.ts';
export * from './kernel/adapters/telemetry/sessionEventReader.ts';
export * from './kernel/adapters/tool/code/codeExecutorTool.ts';
export * from './kernel/adapters/tool/code/codeInterpreter.ts';
export * from './kernel/adapters/tool/meta/spillReadTool.ts';
export * from './kernel/adapters/tool/registryToolPort.ts';
export * from './kernel/adapters/tool/workflow/delegateTool.ts';
export * from './kernel/adapters/user/defaultUserResponder.ts';
export * from './kernel/adapters/vault/cryptoVault.ts';
export * from './kernel/adapters/vault/envVault.ts';
export * from './kernel/adapters/receipts/rekorV2AnchorAdapter.ts';
export * from './kernel/adapters/workspace/gitWorkspaceSnapshot.ts';

export { AesGcmTextCodec } from './kernel/adapters/memory/aesGcmTextCodec.ts';
export type { TextCodec } from './contracts/ports/memory/textCodec.ts';
