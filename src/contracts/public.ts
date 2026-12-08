export type { HttpAuthorizationRequest } from './ports/security/httpAuthorizationRequest.ts';
export type { HttpOperation } from './ports/security/httpOperation.ts';
export type { HttpOperationAuthorizer } from './ports/security/httpOperationAuthorizer.ts';
/**
 * 稳定契约桶（`@omniharness/kernel/contracts`）。
 *
 * 背景：应用过去从 248 条深路径导入内核类型/端口；深路径是**当前消费面**，
 * 不是稳定承诺。本桶把常用 contracts 归到一个语义入口，作为应用迁移目标：
 *
 *  - 只导出 `contracts` 层的类型 / 端口 / 错误常量，零实现（与 `contracts` 纯度一致）；
 *  - 不替代 `src/index.ts` 的 60 符号顶层承诺，也不删除任何既有深路径；
 *  - 应用逐项迁移后，深路径导入棘轮（`consumer:check`）只能下调。
 */
export * from './errors/omniError.ts';

export * from './ports/asset.ts';
export * from './ports/capability.ts';
export * from './ports/composition/omniHarnessRuntime.ts';
export * from './ports/config/fileConfig.ts';
export * from './ports/config/omniHarnessConfig.ts';
export * from './ports/config/rbacConfig.ts';
export * from './ports/config/resolvedConfig.ts';
export * from './ports/config/runtimeLimits.ts';
export * from './ports/decision/decisionEngine/decisionAnswer.ts';
export * from './ports/decision/decisionEngine/decisionQuestion.ts';
export * from './ports/decision/decisionEngine/decisionRequest.ts';
export * from './ports/decision/decisionEngine/decisionResponse.ts';
export * from './ports/mcp/mcpInputHandler.ts';
export * from './ports/mcp/mcpInputRequiredPort.ts';
export * from './ports/mcp/mcpTaskPort.ts';
export * from './ports/media/mediaAnalysisConfig.ts';
export * from './ports/memory/kv.ts';
export * from './ports/memory/longTermMemory.ts';
export * from './ports/memory/memoryExtractor.ts';
export * from './ports/memory/spill.ts';
export * from './ports/memory/storage.ts';
export * from './ports/model/budgetDegrade.ts';
export * from './ports/model/model.ts';
export * from './ports/plugin/plugin.ts';
export * from './ports/plugin/pluginManifest.ts';
export * from './ports/plugin/pluginPermission.ts';
export * from './ports/plugin/pluginProfile.ts';
export * from './ports/runtime/agent.ts';
export * from './ports/runtime/approval.ts';
export * from './ports/runtime/delegation.ts';
export * from './ports/runtime/escalation.ts';
export * from './ports/runtime/event.ts';
export * from './ports/runtime/eventPort.ts';
export * from './ports/runtime/evolution.ts';
export * from './ports/runtime/isolation.ts';
export * from './ports/runtime/plan.ts';
export * from './ports/runtime/runtimeTelemetry.ts';
export * from './ports/runtime/sandbox.ts';
export * from './ports/runtime/todo.ts';
export * from './ports/tool/tool.ts';

export * from './ports/autonomy/graphSummary.ts';
export * from './ports/config/capabilityConfig.ts';
export * from './ports/config/capabilityStack.ts';
export * from './ports/config/decisionEngineConfig.ts';
export * from './ports/decision/decisionEngine.ts';
export * from './ports/memory/vault.ts';
export * from './ports/model/modelAdapterId.ts';
export * from './ports/plugin/applyProfileResult.ts';
export * from './ports/runtime/sandbox/sandboxCapabilityEntry.ts';
export * from './ports/runtime/skill.ts';
export * from './ports/runtime/supervisor.ts';
export * from './ports/runtime/toolGatePort.ts';
export * from './ports/runtime/userResponder.ts';
export * from './ports/security/trustTier.ts';
export * from './ports/server/auditEvent.ts';
export * from './ports/server/rpcMessage.ts';
export * from './ports/server/rpcRequest.ts';
export * from './ports/server/sdkSocket.ts';
export * from './ports/server/transport.ts';
export * from './ports/subagent/subagentPortsShape.ts';
export * from './ports/subagent/subagentTreePort.ts';
export * from './ports/telemetry/traceIntrospection/traceEntry.ts';
export * from './ports/telemetry/traceIntrospection/traceFilter.ts';
export * from './ports/telemetry/traceIntrospection/traceReadRequest.ts';
export * from './ports/telemetry/traceIntrospection/traceReadResult.ts';
export * from './ports/tool/extraTool.ts';
export * from './ports/tool/lsp.ts';
export * from './ports/tool/toolHandler.ts';
export * from './ports/tool/toolInputSink.ts';
export * from './ports/util/spectrum.ts';

export type { TextCodec } from './ports/memory/textCodec.ts';
