# 08　旧接口清点及迁移去向

[总需求](README.md) · [单入口合同](01-single-entry.md)

快照取自 [api-golden.json](../../../scripts/api-golden.json) 与 [包导出](../../../package.json#L17)，基准 a23676dc。13 个代码入口合计 167 个值条目、434 个纯类型条目，共 601 项。同名跨路径重复计数。下表列出目标版本的处置，**不代表已删除或已证明没有消费者**。迁移负责人按每个旧导入登记消费方、使用场景、替代方案、验证版本和移除条件。SDK 负责人核对所有去向，安全敏感项需对应模块复核。

## 根入口逐名映射

| 职责 | 旧名称 | 迁移结果 |
|---|---|---|
| 保留为唯一具名值 | `AttestKernel` | 工厂、实例及其推导类型 |
| 版本和环境 | `API_VERSION`、`ApiVersion`、`AttestHome`、`BuiltinDefaults` | 包元数据和脱敏能力摘要，内部加载默认值 |
| 手动装配 | `Agent`、`Runtime`、`ConfigFactory`、`AgentPort`、`AttestRuntime`、`AttestConfig`、`ResolvedConfig`、`RuntimeLimitsConfig` | create、policy 与 features，配置解析和运行实例内部化 |
| 模型 | `MockModel`、`OpenAiCompatibleModel`、`AnthropicModel`、`OpenAiCompatibleConfig`、`AnthropicModelConfig`、`ModelMessage`、`ModelOutput`、`ModelPort`、`ModelRequest`、`ModelUsage` | 模型快捷串、集成回调参数推导、结果用量 |
| 存储与消息 | `JsonlStorage`、`MemoryStorage`、`SilentEventPort`、`StoragePort`、`KvPort`、`EventPort`、`SessionEvent` | storage、onEvent 和受信存储回调 |
| 审批与隔离 | `AutoApproval`、`DenyApproval`、`RuleApproval`、`PassthroughSandbox`、`PolicySandbox`、`ApprovalDecision`、`ApprovalPort`、`ApprovalRequest`、`EscalationPort`、`RuleApprovalOptions`、`PolicySandboxOptions`、`SandboxPort` | onApproval、policy 和受信隔离集成，危险组合禁止自动转换 |
| 任务与工具 | `AgentResult`、`ToolCall`、`ToolContext`、`ToolDefinition`、`ToolInputSink`、`ToolPort`、`ToolResult` | 任务结果推导、自定义工具贡献、声明式输入输出 |
| 审计 | `AuditPacks`、`JoseReceiptSigner`、`ReceiptChain`、`ActionReceipt`、`AuditPack`、`AuditPackVerdict`、`ReceiptPayload` | audit 业务操作、独立复核与宿主信任材料 |
| 错误 | `AttestError`、`BudgetExceededError`、`ErrorCode`、`ModelCallError` | 调用失败按 code 分类，已运行任务保留业务状态 |

## 子路径退出验收

| 入口 | 值 / 类型 | 去向 | 移除前必须通过 |
|---|---:|---|---|
| `.` | 25 / 35 | 只保留 AttestKernel。以下根名称按职责迁移。 | 新旧消费者及六个日常方法对照 |
| `/embed` | 6 / 25 | 创建输入由工厂推导。A2A 与租约由协议及存储装配，工作流由 operations.workflow 执行，组合检查留在启动层。 | 旧租约、工作流、A2A、组合拒绝案例 |
| `/tools` | 8 / 0 | 内置读写和检索工具由工具包装配，宿主只声明工具范围或提供业务工具。 | 同名覆盖后策略不放宽，工具调用与结果配对 |
| `/receipts` | 46 / 176 | 导出、验证和证书经 audit。其余证明、格式、签名及时间验证组件继续作为内部实现。独立消费者以离线复核模式和独立 CLI 迁移。 | 同一证据的旧版、候选、独立裁决一致，缺外部信任不得报完整合规 |
| `/sandbox` | 18 / 9 | policy 表达最低要求，内核选实际后端并报告能力。宿主自有隔离实现经受信集成。 | 在目标操作系统验证真实执行及降级，缺依赖不得假装隔离 |
| `/governance` | 11 / 36 | 策略、审计和记忆治理由所属模块装配，宿主只指定约束和组织服务。 | 组织拒绝优先，策略服务离线不得放宽 |
| `/mcp` | 13 / 27 | features 中配置客户端或服务端。内部处理协商、恢复、取消及请求上下文。 | 独立 SDK 双端互通，能力声明与实际方法吻合 |
| `/agui` | 4 / 37 | 服务由 features 启用，应用消费公开事件或网络协议，映射器和校验器内置。 | 外部消费端核对事件顺序、取消、终态 |
| `/workbench` | 3 / 9 | 通过 features 启用，地址读 capabilities，服务资源随 close 回收。 | 宿主独立启动、鉴权、断线再连、关闭 |
| `/workbench-view` | 1 / 6 | 由宿主提供可序列化视图与增量事件。浏览器只读数据。真实前端若必须离线投影，先交付等价浏览器构建物或阻止移除。 | 无 Node 依赖的浏览器消费与原投影逐字段比对 |
| `/maintenance` | 7 / 9 | 恢复用 session.preview 与 restore，迁移、保留和回收用 operations.maintain。默认预演，原文件变更须重新确认。 | 迁移中断、预演后文件变化和清理失败均保留现场 |
| `/eval` | 23 / 64 | 可靠性结论随任务或审计材料提供。研究型统计由仓内评测命令或受控离线报告提供，统计器不进入普通宿主依赖。 | 同一输入的数值、缺失状态、准入结论与原报告一致 |
| `/attestError.js` | 2 / 1 | 调用方读取稳定错误数据。保留机读码、可重试性和原因映射，迁移 instanceof 依赖。 | 旧错误分类与新 code 一一对账，敏感内容不外泄 |

## 可核对的完整清单

有些使用方可能直接依赖低层计算、独立验证器或浏览器投影。不能用一个高层操作声称自动等价。先按真实请求重放，无法等价时将该路径登记为破坏性变更及阻塞消费方。不得把 601 个名称逐个搬成 AttestKernel 的静态成员。

### .　60 项

[源码](../../../src/index.ts)

**运行时值**　`Agent`、`AnthropicModel`、`API_VERSION`、`AttestError`、`AttestHome`、`AttestKernel`、`AuditPacks`、`AutoApproval`、`BudgetExceededError`、`BuiltinDefaults`、`ConfigFactory`、`DenyApproval`、`ErrorCode`、`JoseReceiptSigner`、`JsonlStorage`、`MemoryStorage`、`MockModel`、`ModelCallError`、`OpenAiCompatibleModel`、`PassthroughSandbox`、`PolicySandbox`、`ReceiptChain`、`RuleApproval`、`Runtime`、`SilentEventPort`

**纯类型**　`ActionReceipt`、`AgentPort`、`AgentResult`、`AnthropicModelConfig`、`ApiVersion`、`ApprovalDecision`、`ApprovalPort`、`ApprovalRequest`、`AttestConfig`、`AttestRuntime`、`AuditPack`、`AuditPackVerdict`、`EscalationPort`、`EventPort`、`KvPort`、`ModelMessage`、`ModelOutput`、`ModelPort`、`ModelRequest`、`ModelUsage`、`OpenAiCompatibleConfig`、`PolicySandboxOptions`、`ReceiptPayload`、`ResolvedConfig`、`RuleApprovalOptions`、`RuntimeLimitsConfig`、`SandboxPort`、`SessionEvent`、`StoragePort`、`ToolCall`、`ToolContext`、`ToolDefinition`、`ToolInputSink`、`ToolPort`、`ToolResult`

### /embed　31 项

[源码](../../../src/embed.ts)

**运行时值**　`A2aCardVerifier`、`A2aProtocol`、`AdapterCombinationGuard`、`AttestKernel`、`FileSessionLease`、`WorkflowRunner`

**纯类型**　`A2aAgentCard`、`AttestKernelAuditBundle`、`AttestKernelCapabilities`、`AttestKernelDisclosurePack`、`AttestKernelDisclosureSelection`、`AttestKernelInput`、`AttestKernelMcpHandle`、`AttestKernelMcpOptions`、`AttestKernelMcpServeHandle`、`AttestKernelMcpServeOptions`、`AttestKernelReceiptBundle`、`AttestKernelReceiptOptions`、`AttestKernelReceiptsHandle`、`AttestKernelTelemetryOptions`、`AttestKernelWorkbenchHandle`、`AttestKernelWorkbenchOptions`、`CheckpointPreview`、`FileRestoreConfirmation`、`ForkPoint`、`ReceiptPersistOptions`、`SessionView`、`SteeringReceipt`、`SteeringRequest`、`WorkflowRunnerOptions`、`WorkflowStepBinding`

### /tools　8 项

[源码](../../../src/tools.ts)

**运行时值**　`EditFileTool`、`GlobTool`、`GrepTool`、`MemoryConsolidator`、`MemoryDirectoryTool`、`ReadFileTool`、`ShellTool`、`WriteFileTool`

**纯类型**　无

### /receipts　222 项

[源码](../../../src/receipts.ts)

**运行时值**　`AatExporter`、`AuditBundles`、`AuditChainError`、`AuditDeliveries`、`AuditEvidenceComposer`、`AuditLog`、`AuditPacks`、`AuditPackVerifier`、`AuditRecorder`、`AuthorizationLedger`、`AuthorizationLedgerError`、`ConformalAatVerifier`、`ContextTaint`、`DelegationChain`、`DelegationTrustRegistry`、`DisclosurePacks`、`Ed25519AgentIdentity`、`EnvelopeSignature`、`EventMerkle`、`EvidenceAnchoring`、`EvidenceEnvelopeBuilder`、`EvidenceVerifier`、`ExecutionCertificates`、`ExecutionGraphs`、`HmacWitness`、`InTotoStatements`、`Jcs`、`JcsError`、`JoseReceiptSigner`、`ReceiptChain`、`ReceiptPolicy`、`RekorOfflineVerifier`、`Rfc3161Anchor`、`Rfc3161CertificateChain`、`Rfc3161Revocation`、`Rfc3161Verifier`、`SelectiveReceiptProofs`、`Shape`、`SigstoreBundleVerifier`、`TaintAttestationBuilder`、`TransparencyCheckpointRecorder`、`TufPinnedBundleVerifier`、`TufTrustRootResolver`、`WitnessProfilePolicy`、`WitnessQuorumVerifier`、`WitnessThreshold`

**纯类型**　`AatActionType`、`AatOutcome`、`AatProblem`、`AatProblemCode`、`AatRecord`、`AatRecordPhase`、`AatReliabilitySummary`、`AatSignature`、`AatTrustLevel`、`AatVerdict`、`ActionReceipt`、`AnchorPort`、`ArtifactReader`、`AttenuateDelegationInput`、`AuditApprovalRecord`、`AuditBundle`、`AuditBundleProblem`、`AuditBundleProblemCode`、`AuditBundleRun`、`AuditBundleSession`、`AuditBundleVerdict`、`AuditCalibrationSnapshotRecord`、`AuditChainReport`、`AuditContextTaintRecord`、`AuditDecisionRecord`、`AuditDecisionResult`、`AuditDelegationRecord`、`AuditDeliveryArtifact`、`AuditDeliveryDecodeOptions`、`AuditDeliveryManifest`、`AuditDeliveryOptions`、`AuditDeliveryPart`、`AuditDeliveryPayload`、`AuditEventPayload`、`AuditEventSink`、`AuditHeartbeatRecord`、`AuditLogOptions`、`AuditPack`、`AuditPackExpectation`、`AuditPackVerdict`、`AuditPolicySnapshotRecord`、`AuditRecord`、`AuditRecordKind`、`AuditTombstoneRecord`、`AuthorizationIssueRequest`、`AuthorizationProblemCode`、`AuthorizationToken`、`AuthorizationVerdict`、`BuildAatOptions`、`BuildAatResult`、`BuildAuditBundleOptions`、`BuildDisclosurePackOptions`、`BuildExecutionCertificateOptions`、`BuildExecutionGraphOptions`、`BuildTaintAttestationInput`、`CalibrationUnit`、`CalibrationUnitsByClass`、`CalibrationUnitsDeltaEvidence`、`CalibrationUnitsEvidence`、`CalibrationUnitsFullEvidence`、`ConformalAatProblem`、`ConformalAatProblemCode`、`ConformalAatVerdict`、`ConformalDecisionEvidence`、`ConformalDecisionRecord`、`ConformalEvidenceSource`、`DelegationAuthority`、`DelegationProblem`、`DelegationProblemCode`、`DelegationRevocationPort`、`DelegationSignature`、`DelegationToken`、`DelegationTrustStore`、`DelegationUsage`、`DelegationVerdict`、`DelegationVerifierPort`、`DisclosedEvent`、`DisclosedReceipt`、`DisclosurePack`、`DisclosurePackProblem`、`DisclosurePackProblemCode`、`DisclosurePackRun`、`DisclosurePackSession`、`DisclosurePackVerdict`、`EvidenceAnchor`、`EvidenceAnchorBatchResult`、`EvidenceAnchorReceipt`、`EvidenceEnvelope`、`EvidencePolicy`、`EvidenceSealInput`、`EvidenceSignerPort`、`EvidenceSigningRequest`、`EvidenceVerdict`、`ExecutionCertificate`、`ExecutionCertificateProblem`、`ExecutionCertificateProblemCode`、`ExecutionCertificateReceiptBinding`、`ExecutionCertificateVerdict`、`ExecutionGraph`、`ExecutionGraphEdge`、`ExecutionGraphNode`、`ExecutionGraphProblem`、`ExecutionGraphProblemCode`、`ExecutionGraphRun`、`ExecutionGraphVerdict`、`InTotoDigest`、`InTotoStatement`、`InTotoSubject`、`IssueRootDelegationInput`、`MerkleInclusionProof`、`ReceiptAction`、`ReceiptAnchor`、`ReceiptAppendRequest`、`ReceiptChainPort`、`ReceiptChainSummary`、`ReceiptPayload`、`ReceiptPolicyOptions`、`ReceiptProblem`、`ReceiptProblemCode`、`ReceiptSignature`、`ReceiptSigner`、`ReceiptTrustTier`、`ReceiptVerdict`、`ReceiptWitnessQuorum`、`RekorEntry`、`RekorProblemCode`、`RekorV2AnchorOptions`、`RekorV2Transport`、`RekorVerdict`、`Rfc3161ChainInput`、`Rfc3161ChainVerdict`、`Rfc3161Problem`、`Rfc3161ProblemCode`、`Rfc3161RevocationEvidence`、`Rfc3161RevocationInput`、`Rfc3161RevocationVerdict`、`Rfc3161TrustInput`、`Rfc3161Verdict`、`Rfc3161VerdictStatus`、`Rfc3161VerifyOptions`、`RiskFeatures`、`SignedAuditBundle`、`SignedDisclosurePack`、`SignedExecutionCertificate`、`SignedExecutionGraph`、`SignedReceiptSummary`、`SigstoreBundlePolicy`、`SigstoreBundleV03`、`SigstoreBundleVerdict`、`SigstoreDsseEnvelope`、`SigstoreTlogEntry`、`StepUpReceipt`、`TaintAttestation`、`TaintLevel`、`TaintProblem`、`TaintProblemCode`、`TaintSignature`、`TaintVerdict`、`ToolEffectClass`、`ToolIntentKind`、`ToolIntentRisk`、`TransparencyAnchorPort`、`TrustStore`、`TufTrustRoot`、`VerifyAuditBundleOptions`、`VerifyDisclosurePackOptions`、`VerifyExecutionCertificateOptions`、`VerifyExecutionGraphOptions`、`WitnessAttestation`、`WitnessPort`、`WitnessProfile`、`WitnessProfileProblemCode`、`WitnessProfileRequest`、`WitnessProfileVerdict`、`WitnessQuorumOptions`、`WitnessVerdict`

### /sandbox　27 项

[源码](../../../src/sandbox.ts)

**运行时值**　`BuiltinWasmRunner`、`ContainerSandbox`、`DEFAULT_MAX_MODULE_BYTES`、`EgressProxy`、`EgressProxyLauncher`、`IsolationLadder`、`IsolationLadderFactory`、`LinuxBwrapSandbox`、`LinuxLandlockSandbox`、`LinuxUnshareSandbox`、`MacOsSeatbeltSandbox`、`NetworkEgressGuard`、`NetworkIsolationBackendResolver`、`RestrictedSandbox`、`SandboxCapabilityTable`、`SandboxManager`、`WindowsNativeSandbox`、`WslBwrapSandbox`

**纯类型**　`BuiltinWasmRunnerOptions`、`CapabilityRecord`、`IsolationLadderOptions`、`NetworkIsolationBackendPort`、`NetworkIsolationBackendVerdict`、`NetworkIsolationProbe`、`OsSandboxRunner`、`WasmRunner`、`WindowsNativeSandboxDeps`

### /governance　47 项

[源码](../../../src/governance.ts)

**运行时值**　`AuthZenFactsProjector`、`AuthZenFloorPolicy`、`AuthZenRequestGuard`、`ExternalPdpResultNormalizer`、`HashChainPromotionLedger`、`JsonlRuntimeTelemetry`、`MemoryGovernance`、`PolicySnapshotBuilder`、`PromotionHistoryService`、`ProvenanceIssuer`、`WasmPolicyEvaluator`

**纯类型**　`AuthZenAction`、`AuthZenActor`、`AuthZenContext`、`AuthZenDecision`、`AuthZenDecisionPort`、`AuthZenDecisionResponse`、`AuthZenEvaluationStatus`、`AuthZenFloorMode`、`AuthZenFloorOptions`、`AuthZenPolicyConfig`、`AuthZenPolicyEvaluator`、`AuthZenRequest`、`AuthZenResource`、`AuthZenVerdict`、`BuildPolicySnapshotInput`、`ExternalPdpResult`、`HashChainPromotionLedgerOptions`、`JsonlRuntimeTelemetryOptions`、`LedgerObserver`、`MemoryAdmission`、`MemoryProvenance`、`MemoryProvenanceInput`、`OrganizationPolicyReference`、`PolicyMappingAudit`、`PolicyRuleRef`、`PolicySnapshot`、`PromotionHistoryRow`、`PromotionHistoryView`、`ProvenanceAsset`、`ProvenanceBuildRequest`、`ProvenanceCertificate`、`ProvenanceIssuerIdentity`、`ProvenanceVerification`、`RollbackTarget`、`WasmPolicyBundle`、`WasmRunnerPort`

### /mcp　40 项

[源码](../../../src/mcp.ts)

**运行时值**　`McpApprovalInputHandler`、`McpAskUserInputHandler`、`McpCompositeInputHandler`、`McpHttpAssembly`、`McpMrtrResumeBridge`、`McpProtocol`、`McpProtocolNegotiator`、`McpRequestContext`、`McpServersBridge`、`McpServeRunner`、`McpStatelessRequestMeta`、`McpTaskLoop`、`SdkPreferredMcpConnector`

**纯类型**　`McpApprovalInputHandlerOptions`、`McpAskUserInputHandlerOptions`、`McpBridgeResult`、`McpClientPort`、`McpConnectionHandle`、`McpConnectorPort`、`McpCtaPort`、`McpCtaRequest`、`McpCtaVerdict`、`McpHttpAssemblyOptions`、`McpInputRequiredContext`、`McpInputRequiredDecision`、`McpInputRequiredPort`、`McpServeDeps`、`McpServeOptions`、`McpServerConfig`、`McpServeResult`、`McpServersBridgeOptions`、`McpServersBridgeReport`、`McpSkillDescriptor`、`McpStatelessMetaOptions`、`McpTaskCreateRequest`、`McpTaskLoopOptions`、`McpTaskPort`、`McpTaskRecord`、`McpTaskStatus`、`SdkPreferredMcpConnectorDeps`

### /agui　41 项

[源码](../../../src/agui.ts)

**运行时值**　`AgUiConformanceVerifier`、`AgUiEventMapper`、`AgUiEventStream`、`AgUiHttpServer`

**纯类型**　`AgUiActivityDeltaEvent`、`AgUiActivitySnapshotEvent`、`AgUiAgentRunner`、`AgUiBaseEvent`、`AgUiConformanceVerdict`、`AgUiCustomEvent`、`AgUiEvent`、`AgUiEventType`、`AgUiHttpServerOptions`、`AgUiJsonPatchAddOperation`、`AgUiJsonPatchCopyOperation`、`AgUiJsonPatchMoveOperation`、`AgUiJsonPatchOperation`、`AgUiJsonPatchRemoveOperation`、`AgUiJsonPatchReplaceOperation`、`AgUiJsonPatchTestOperation`、`AgUiMessagesSnapshotEvent`、`AgUiRawEvent`、`AgUiReasoningContentEvent`、`AgUiReasoningEndEvent`、`AgUiReasoningStartEvent`、`AgUiRunErrorEvent`、`AgUiRunFinishedEvent`、`AgUiRunInput`、`AgUiRunStartedEvent`、`AgUiSchemaBaseline`、`AgUiStateDeltaEvent`、`AgUiStateSnapshotEvent`、`AgUiStepFinishedEvent`、`AgUiStepStartedEvent`、`AgUiTextMessageContentEvent`、`AgUiTextMessageEndEvent`、`AgUiTextMessageStartEvent`、`AgUiToolCallArgsEvent`、`AgUiToolCallEndEvent`、`AgUiToolCallResultEvent`、`AgUiToolCallStartEvent`

### /workbench　12 项

[源码](../../../src/workbench.ts)

**运行时值**　`SessionProjector`、`WorkbenchHub`、`WorkbenchServer`

**纯类型**　`PendingAsk`、`SessionInfo`、`SessionListener`、`WorkbenchHubOptions`、`WorkbenchListenAddress`、`WorkbenchMessage`、`WorkbenchServerOptions`、`WorkbenchState`、`WorkbenchTokenSource`

### /workbench-view　7 项

[源码](../../../src/workbenchView.ts)

**运行时值**　`SessionProjector`

**纯类型**　`AskAnswer`、`AskOption`、`AskQuestion`、`PendingAsk`、`WorkbenchMessage`、`WorkbenchState`

### /maintenance　16 项

[源码](../../../src/maintenance.ts)

**运行时值**　`CheckpointManager`、`GitWorkspaceSnapshot`、`MaintenanceRunner`、`ServeInstance`、`SessionGc`、`SessionStorageLocation`、`TmpSweep`

**纯类型**　`CheckpointMeta`、`MaintenanceOptions`、`MaintenanceReport`、`ServeInstanceRecord`、`SessionGcOptions`、`SessionGcReport`、`TmpEntry`、`TmpSweepOptions`、`TmpSweepReport`

### /eval　87 项

[源码](../../../src/eval.ts)

**运行时值**　`BenjaminiHochberg`、`BinomialIntervalEstimator`、`ConformanceBaselineGuard`、`ConformanceProjection`、`ContextualPrefixBuilder`、`EvalBudgetProfilePolicy`、`EvalReleaseGate`、`InjectionMetric`、`InjectionSnapshotAggregator`、`ModelCapabilityProbe`、`MutationGate`、`PairedEffectSizeEstimator`、`PairedSignificanceTest`、`PassAtKEstimator`、`ReliabilityReports`、`RetrievalAblation`、`RetrievalFusion`、`RetrievalPoisoningGate`、`StratifiedBootstrapEstimator`、`TimeHorizonMeter`、`TraceFold`、`TraceMatch`、`TrajectoryRules`

**纯类型**　`BinomialInterval`、`CaseOutcome`、`CategoryStat`、`ConformanceBaseline`、`ConformanceCheck`、`ConformanceObservation`、`ConformanceProblemCode`、`ConformanceReport`、`ContextualPrefixOptions`、`EvalBudgetProblemCode`、`EvalBudgetProfile`、`EvalBudgetRequest`、`EvalBudgetVerdict`、`EvalFailureClass`、`EvalGateConfidenceIntervals`、`EvalGateEvidence`、`EvalGateEvidenceCall`、`EvalGateEvidenceRules`、`EvalGateEvidenceTrajectory`、`EvalGateOptions`、`EvalGateProvenance`、`EvalGateReport`、`EvalGateStratum`、`EvalGateTask`、`EvalGateVerdict`、`EvalRecoveryLabel`、`ExpectedCall`、`ExpectedTrajectory`、`FdrAdjustment`、`GateCandidate`、`InjectionCase`、`LongTaskSpec`、`ModelCapabilityCard`、`ModelProbeOutcome`、`MutationGateReport`、`MutationSite`、`PairedEffectSize`、`PairedSignificance`、`PassAtKEstimate`、`ReliabilityInjection`、`ReliabilityInput`、`ReliabilityMemory`、`ReliabilityReport`、`RetrievalAblationCase`、`RetrievalAblationLayer`、`RetrievalAblationReport`、`RetrievalAblationRow`、`RetrievalGatePolicy`、`RetrievalGateProblemCode`、`RetrievalGateVerdict`、`SignedReliabilityReport`、`SnapshotReport`、`SourceStat`、`TimeHorizonBucket`、`TimeHorizonReport`、`TimeHorizonSample`、`TraceArgsMatchMode`、`TraceMatchMode`、`TraceMatchOptions`、`Trajectory`、`TrajectoryCall`、`TrajectoryFinding`、`TrajectoryRulesOptions`、`TrajectoryVerdict`

### /attestError.js　3 项

[源码](../../../src/attestError.ts)

**运行时值**　`AttestError`、`ErrorCode`

**纯类型**　`ErrorCodeValue`
