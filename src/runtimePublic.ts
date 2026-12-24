/**
 * 运行时过渡入口（`@attestkern/kernel/runtime`），已冻结，供存量宿主使用。
 * 新接入优先使用顶层 SDK。替代条件与迁移期见 docs/API_CONSUMERS.md。
 */
export { ASSET_PACK_ENTRY, AssetPackCodec } from './kernel/asset/assetPackCodec.ts';
export type { PackSigningIdentity, PackVerification, PublisherTrust } from './kernel/asset/assetPackCodec.ts';
export { AssetPackInstaller, type AssetPackInstallerOptions } from './kernel/asset/assetPackInstaller.ts';
export { RoutineScheduler } from './kernel/automation/routineScheduler.ts';
export { GoalChecker, type GoalCheck, type GoalCheckContext } from './kernel/autonomy/goalChecker.ts';
export { DEFAULT_GOAL_MAX_ITERATIONS, GoalRunner } from './kernel/autonomy/goalRunner.ts';
export type { GoalResult, GoalRunnerOptions } from './kernel/autonomy/goalRunner.ts';
export { GraphStore, type GraphSummary } from './kernel/autonomy/graphStore.ts';
export { WorkflowRunLog, type WorkflowRunEndLine, type WorkflowRunHeader, type WorkflowRunLine, type WorkflowRunReplay,
  type WorkflowStepEndLine, type WorkflowStepStartLine } from './kernel/autonomy/workflowRunLog.ts';
export { WorkflowRunner } from './kernel/composition/workflowRunner.ts';
export { DEFAULT_WORKFLOW_CONCURRENCY, WorkflowCycleError, WorkflowSpecError } from './kernel/autonomy/workflowRunner.ts';
export type { GraphNodeStatus, GraphNodeUpdate, WorkflowRunnerOptions, WorkflowStepBinding } from './kernel/autonomy/workflowRunner.ts';
export type { WorkflowDef } from './contracts/ports/autonomy/workflowDef.ts';
export type { WorkflowStep } from './contracts/ports/autonomy/workflowStep.ts';
export type { WorkflowStepGuard } from './contracts/ports/autonomy/workflowStepGuard.ts';
export type { WorkflowStepStatus } from './contracts/ports/autonomy/workflowStepStatus.ts';
export { WorkflowStepStatuses } from './kernel/autonomy/workflowStepStatuses.ts';
export type { WorkflowResult } from './kernel/autonomy/workflowTypes/workflowResult.ts';
export type { WorkflowStepResult } from './kernel/autonomy/workflowTypes/workflowStepResult.ts';
export { MAX_WASM_SKILL_MODULE_BYTES, WasmSkillSchema } from './kernel/capability/schemas/wasmSkillSchema.ts';
export type { WasmSkillAsset } from './kernel/capability/schemas/wasmSkillSchema.ts';
export { Runtime, type AttestRuntime } from './kernel/composition/runtime.ts';
export { DoctorReportBuilder } from './kernel/composition/doctorReportBuilder.ts';
export { ServiceKeys } from './contracts/ports/composition/serviceKeys.ts';
export type { DoctorReport } from './contracts/ports/runtime/doctorReport.ts';
export type { DoctorCheck } from './contracts/ports/runtime/doctorCheck.ts';
export { ConfigError, ConfigFieldGuard } from './kernel/config/configError.ts';
export { ConfigFactory, type AttestConfig, type DecisionEngineConfig, type ExtraTool, type ResolvedConfig,
  type SelfVerifyConfig, type SubagentPortSeed } from './kernel/config/configFactory.ts';
export { ConfigFile, configFile, type FileConfig, type FileMcpServer, type InterjectionConfig, type LayeredOptions,
  type ModelRouterConfig, type ModelRouterEntryConfig, type PermissionConfig, type PermissionRuleConfig,
  type PermissionRuleDecision, type ProviderPresetConfig,
  type WorkspaceTrustOptions } from './kernel/config/configFile.ts';
export { ConfigRebase } from './kernel/config/configRebase.ts';
export { CredentialResolver } from './kernel/config/credentialResolver.ts';
export { DefaultPromptFragments, type PromptEnvironment } from './kernel/config/defaultPromptFragments.ts';
export { ProfileLoader, profileLoader } from './kernel/config/profileLoader.ts';
export { PROVIDER_PRESETS, ProviderPresets, providerPresets } from './kernel/config/providerPresets.ts';
export type { ProviderPreset } from './kernel/config/providerPresets.ts';
export { WorkspaceTrust, type WorkspaceTrustResolveOptions } from './kernel/config/workspaceTrust.ts';
export { CompactionStateCodec } from './kernel/util/compactionStateCodec.ts';
export { ContextAssembler } from './kernel/util/contextAssembler.ts';
export { CONTEXT_CATEGORIES, ContextBreakdownEstimator, type ContextBreakdown, type ContextBreakdownInput,
  type ContextBreakdownRow, type ContextCategoryKey, type ContextCategoryMeta,
  type ModelContextSnapshot } from './kernel/core/turn/contextBreakdownEstimator.ts';
export { COMPACTION_MARKER, ContextCompactor, type CompactionOptions, type CompactionResult, type CompactionState,
  type RequestOverhead, type ShrinkReport } from './kernel/util/contextCompactor.ts';
export { ContextWindowCatalog, DEFAULT_CONTEXT_WINDOW } from './foundation/contextWindowCatalog.ts';
export { SpillPolicy, type SpillPolicyOptions } from './kernel/context/spillPolicy.ts';
export { MESSAGE_OVERHEAD_TOKENS, TokenEstimator, type TokenAccountableMessage } from './foundation/tokenEstimator.ts';
export { ToolResultSpiller, type SpillerOptions } from './kernel/context/toolResultSpiller.ts';
export { Agent, type AgentResult } from './kernel/composition/agent.ts';
// Durable 三语义（B+ 方案 P2，语义显式化、不绑定外部引擎）。
export { DurableResumeGuard } from './kernel/core/durable/durableResumeGuard.ts';
export type { RecoveryUnit } from './contracts/ports/runtime/durable/recoveryUnit.ts';
export type { EffectAmbiguity } from './contracts/ports/runtime/durable/effectAmbiguity.ts';
export type { VersionContract } from './contracts/ports/runtime/durable/versionContract.ts';
export type { DurableResumeRequest } from './contracts/ports/runtime/durable/durableResumeRequest.ts';
export type { DurableResumeReport } from './contracts/ports/runtime/durable/durableResumeReport.ts';
export type { DurableResumeProblemCode } from './contracts/ports/runtime/durable/durableResumeProblemCode.ts';
export { AppendOnlyEventLog } from './kernel/core/appendOnlyEventLog.ts';
export { CheckpointManager, type CheckpointMeta, type CheckpointOptions } from './kernel/adapters/storage/checkpointManager.ts';
export { Container, type ContainerPort } from './kernel/composition/container.ts';
export { EventFactory, eventFactory } from './kernel/composition/eventFactory.ts';
export { PendingRequestFactory } from './kernel/core/pendingRequestFactory.ts';
export { ToolCallPairs } from './kernel/core/toolCallPairs.ts';
export type { ToolCallEntry, ToolCallPair, ToolResultEntry } from './kernel/core/toolCallPairs.ts';
export { InterruptedToolCalls, type InterruptedToolCall } from './kernel/core/interruptedToolCalls.ts';
export { ResumeCommandResolver } from './kernel/core/resumeCommandResolver.ts';
export { SessionRecorder } from './kernel/composition/sessionRecorder.ts';
export { InterjectionClassifier } from './kernel/core/steering/interjectionClassifier.ts';
export type { InterjectionDecision, InterjectionReason } from './kernel/core/steering/interjectionClassifier.ts';
export { StepRunner, type StepOutcome, type StepRunnerDeps } from './kernel/composition/stepRunner.ts';
export { ApprovalSuspendedError, FAIL_CLOSED_ELEVATED_SANDBOX, MUTATING_TOOLS, REPO_MAP_INVALIDATING_TOOLS, ToolGate,
  type ToolGateOptions, type ToolGatePort } from './kernel/composition/toolGate.ts';
export { TurnRunner, TurnStopReason, type CompletionGate, type TurnCompletionServices, type TurnOutcome,
  type TurnRunnerOptions, type TurnServices } from './kernel/core/turnRunner.ts';
export { InjectionMetric } from './kernel/eval/injectionMetric.ts';
export { InjectionSnapshotAggregator, type CaseOutcome, type CategoryStat, type InjectionCase, type SnapshotReport,
  type SourceStat } from './kernel/eval/injectionSnapshotAggregator.ts';
export { Benchmark } from './kernel/evolution/benchmark.ts';
export { EvolutionControllerImpl, type RlvrStage } from './kernel/evolution/evolutionControllerImpl.ts';
export { FailClosedEvolutionGate, type BenchmarkFn, type FailClosedEvolutionGateOptions,
  type SafetyCheck } from './kernel/evolution/failClosedEvolutionGate.ts';
export { HashChainPromotionLedger } from './kernel/governance/hashChainPromotionLedger.ts';
export type { HashChainPromotionLedgerOptions, LedgerObserver } from './kernel/governance/hashChainPromotionLedger.ts';
export { RlvrController, RlvrEvolutionController } from './kernel/evolution/rlvrController.ts';
export type { RlvrCycleReport, RlvrEvolutionBundle, RlvrEvolutionOptions } from './kernel/evolution/rlvrController.ts';
export { TwistDiscoveryEngine, type TwistDiscoveryOptions } from './kernel/evolution/twistDiscoveryEngine.ts';
export { VerifiableReward } from './kernel/evolution/verifiableReward.ts';
export type { VerifiableCodeRewardOptions, VerifiableRewardFn } from './kernel/evolution/verifiableReward.ts';
export { PromotionHistoryService, type PromotionHistoryRow, type PromotionHistoryView,
  type RollbackTarget } from './kernel/governance/promotionHistoryService.ts';
export { ProvenanceIssuer, type ProvenanceAsset, type ProvenanceBuildRequest, type ProvenanceCertificate,
  type ProvenanceIssuerIdentity, type ProvenanceObserver, type ProvenanceProblemCode,
  type ProvenanceVerification } from './kernel/governance/provenanceIssuer.ts';
export { NativeKernel, NativeKernelUnavailableError, type NativeDecision } from './kernel/native/nativeKernel.ts';
// 可观测性字段归并（P1-D 字段漂移：gen_ai.provider.name / gen_ai.system，COALESCE 不求和）。
export { AttributeCoalescer } from './kernel/observability/attributeCoalescer.ts';
export type { CoalescableAttribute } from './contracts/ports/telemetry/coalescableAttribute.ts';
export { MIGRATING_GEN_AI_KEYS } from './kernel/observability/genAiSemconv.ts';
export type { AttributeCoalesceField } from './contracts/ports/telemetry/attributeCoalesceField.ts';
export type { AttributeCoalesceResult } from './contracts/ports/telemetry/attributeCoalesceResult.ts';
export { CacheHitRateWatch, DEFAULT_LOW_HIT_RATE_THRESHOLD, LOW_HIT_RATE_ENV_KEY, LOW_HIT_RATE_EVENT,
  MIN_CALLS_FOR_JUDGEMENT, type CacheHitRateBreach,
  type CacheHitRateSample } from './kernel/observability/cacheHitRateWatch.ts';
export { CacheMissAttributionAnalyst, type CacheMissAttribution, type CacheMissCause,
  type CacheMissSignals } from './kernel/observability/cacheMissAttributionAnalyst.ts';
export { BUNDLE_MANIFEST_ENTRY, BundleCodec, type BundleReadResult } from './kernel/plugin/bundleCodec.ts';
export { Manifest, type PluginDescriptor, type PluginManifest } from './kernel/plugin/manifest.ts';
export { PackGrader, type PackGradeCode, type PackGradeInput, type PackGradeObserver, type PackGradeReport,
  type PackRating, type SandboxLegVerdict } from './kernel/plugin/packGrader.ts';
export { PackStaticScanner, type FindingSeverity, type PackCapability, type PackFinding,
  type PackScanReport } from './kernel/plugin/packStaticScanner.ts';
export { ALL_PERMISSIONS, DANGEROUS_PERMISSIONS, Permission } from './kernel/plugin/permission.ts';
export type { PluginPermission } from './kernel/plugin/permission.ts';
export { PermissionDeniedError } from './kernel/plugin/permissionDeniedError.ts';
export { PermissionGate, type PermissionDecision } from './kernel/plugin/permissionGate.ts';
export { PluginBundler, type BundleManifest, type BundlePatch, type BundlePluginRef, type PackBundleOptions,
  type PackBundleResult, type UnpackBundleOptions, type UnpackBundleResult } from './kernel/plugin/pluginBundler.ts';
export { PluginLoader } from './kernel/plugin/pluginLoader.ts';
export { PluginManager } from './kernel/plugin/pluginManager.ts';
export { PluginProfileStore, type ApplyProfileOptions, type ApplyProfileResult, type PluginProfile,
  type PluginProfileSummary } from './kernel/plugin/pluginProfileStore.ts';
export { BundledSource, DEFAULT_REGISTRY_URL, FileRegistrySource, LocalDirSource, PluginRegistry, RegistrySourcesShared,
  RemoteHttpSource, type PluginRegistryOptions, type RegistrySource, type RemoteDownloader,
  type RemoteFetcher } from './kernel/plugin/pluginRegistry.ts';
export { PrivateSkillSource, type BundleTrustTier, type PrivateSkillSourceOptions, type SkillSourceDenialCode,
  type SkillSourceEntry, type SkillSourceObserver,
  type SkillSourceSyncReport } from './kernel/plugin/privateSkillSource.ts';
export { PluginWorkerMetrics, type PluginWorkerMetricsSnapshot } from './kernel/plugin/worker/pluginWorkerMetrics.ts';
export { RpcClientGenerator } from './kernel/protocol/rpcClientGenerator.ts';
export { RpcProtocolSchema } from './kernel/protocol/rpcProtocolSchema.ts';
export { Jcs, JcsError } from './foundation/jcs.ts';
export { JsonRpc, jsonRpc } from './contracts/server/jsonRpc.ts';
export type { RpcError, RpcMessage, RpcNotification, RpcRequest, RpcResponse } from './contracts/server/jsonRpc.ts';
export { SdkClient, type SdkClientOptions } from './kernel/rpc/sdkClient.ts';
export { EnforcementModeResolver, type EnforcementMode } from './kernel/core/turn/enforcementModeResolver.ts';
export { SsrfGuard, type SsrfDnsResolver, type SsrfOptions, type SsrfVerdict } from './kernel/security/ssrfGuard.ts';
export { DEFAULT_SSRF_POLICY, SsrfPolicy } from './kernel/security/ssrfPolicy.ts';
export type { ResolvedSsrfPolicy, SsrfPolicyConfig } from './kernel/security/ssrfPolicy.ts';
export { ToolOutputTrust, type ContentTrustTier } from './kernel/util/toolOutputTrust.ts';
export type { MoireMeta } from './contracts/ports/skill/moireMeta.ts';
export type { MoireOptions } from './contracts/ports/skill/moireOptions.ts';
export type { Skill } from './contracts/ports/skill/skill.ts';
export type { SkillEntry } from './contracts/ports/skill/skillEntry.ts';
export { SkillManifestSigner, type SignedSkillManifest } from './kernel/skill/skillManifestSigner.ts';
export { SkillMdCodec } from './kernel/skill/skillMdCodec.ts';
export { SkillRegistry, type SkillSelectOptions } from './kernel/skill/skillRegistry.ts';
export { SubagentTree } from './kernel/subagent/subagentTree.ts';
export { SupervisorKernel } from './kernel/supervisor/supervisorKernel.ts';
export { LineTransport, type Transport } from './kernel/transport/lineTransport.ts';
export { WebSocketSdkSocket, type MinimalWebSocket, type SdkSocket } from './kernel/transport/webSocketSdkSocket.ts';
export { WsConnection } from './kernel/transport/wsConnection/wsConnection.ts';
export { WsServer } from './kernel/transport/wsConnection/wsServer.ts';
export { ArrayAt } from './foundation/arrayAt.ts';
export { AsyncChildProcess, type RunProcessOptions, type SpawnSyncLikeResult,
  type SpawnSyncLikeUtf8Result } from './kernel/util/asyncChildProcess.ts';
export { BuiltinDefaults, builtinDefaults } from './kernel/util/builtinDefaults.ts';
export { FileLock, type FileLockOptions, type FileLockOwner } from './kernel/util/concurrency/fileLock.ts';
export { AsyncFileLock } from './kernel/util/concurrency/asyncFileLock.ts';
export { PendingRequests } from './foundation/concurrency/pendingRequests.ts';
export type { PendingHandlers, PendingTimeout } from './foundation/concurrency/pendingRequests.ts';
export { Retry, type BackoffParams, type RetryOptions } from './kernel/util/concurrency/retry.ts';
export { Ed25519PublicKey } from './foundation/ed25519PublicKey.ts';
export { EigenSpectrum, RESONANCE_BINS, eigenSpectrum } from './kernel/util/eigenspectrum.ts';
export { EndpointDefaults, endpointDefaults, type ModelAdapterDefaults, type ResolvedAdapterDefaults,
  type ServiceEndpointDefaults } from './kernel/util/endpointDefaults.ts';
export { HashChain } from './kernel/util/hashChain.ts';
export { Id } from './kernel/util/id.ts';
export { JsonObjectFile } from './kernel/util/jsonObjectFile.ts';
export { LocalDay } from './kernel/util/localDay.ts';
export { SessionEventValidator } from './kernel/util/sessionEventValidator.ts';
export { Logger, log, type LogLevel, type LogSink } from './kernel/util/logger.ts';
export { MimeType } from './kernel/util/mimeType.ts';
export { AttestHome } from './kernel/util/attestHome.ts';
export { OutputDecoder } from './kernel/util/outputDecoder.ts';
export { PortablePath } from './kernel/util/portablePath.ts';
export { QuantileSketch } from './kernel/util/quantileSketch.ts';
export { RuntimeLimits, runtimeLimits } from './kernel/util/runtimeLimits.ts';
export { SecretRedactor } from './foundation/secretRedactor.ts';
export { ARCHIVE_DIR_NAME, SessionArchiveLayout, type ArchiveMoveResult } from './kernel/util/sessionArchiveLayout.ts';
export { SessionSummaryBuilder, type SessionSummary, type SummaryEvent } from './kernel/util/sessionSummaryBuilder.ts';
export { SessionSummarySidecar, type StoredSessionSummary } from './kernel/util/sessionSummarySidecar.ts';
export { PathTraversalError, WorkspaceGuard } from './kernel/util/workspaceGuard.ts';
export { WorkspaceSafeFs, type WorkspaceSafeFsErrorCode, type WorkspaceSafeFsOptions, type WorkspaceSafeReadResult,
  type WorkspaceSafeStatResult } from './kernel/util/workspaceSafeFs.ts';
export { WorkspaceIdentity } from './kernel/util/workspaceIdentity.ts';
export { ExternalCliWorker, type ExternalCliWorkerSpec } from './kernel/worker/externalCliWorker.ts';
export { SimpleWorker } from './kernel/worker/simpleWorker.ts';
export type { Worker, WorkerRequest, WorkerResult } from './contracts/ports/worker/worker.ts';
export { WorkerOrchestrator, type DelegateTask } from './kernel/worker/workerOrchestrator.ts';
export { WorkerRegistry } from './kernel/worker/workerRegistry.ts';
export type { CronNextRun } from './contracts/ports/schedule/cronNextRun.ts';
export type { CronSchedulePort } from './contracts/ports/schedule/cronSchedulePort.ts';
export type { CronValidation } from './contracts/ports/schedule/cronValidation.ts';
export type { Routine } from './contracts/ports/schedule/routine.ts';
export type { RoutineSchedule } from './contracts/ports/schedule/routineSchedule.ts';
export type { RoutineSchedulerOptions } from './contracts/ports/schedule/routineSchedulerOptions.ts';
export type { RoutineRetryOptions } from './contracts/ports/schedule/routineRetryOptions.ts';
export type { RpcFieldFormat } from './contracts/ports/protocol/rpcFieldFormat.ts';
export type { RpcFieldSchema } from './contracts/ports/protocol/rpcFieldSchema.ts';
export type { RpcFieldType } from './contracts/ports/protocol/rpcFieldType.ts';
export type { RpcMethodSchema } from './contracts/ports/protocol/rpcMethodSchema.ts';
export type { RpcProtocol, RpcProtocolSchemaOptions,
  RpcValidationLimits } from './contracts/ports/protocol/rpcProtocol.ts';
export type { RpcValidationIssue } from './contracts/ports/protocol/rpcValidationIssue.ts';
