import type { ResolvedConfig } from '../config/resolvedConfig.ts';
import type { ResolvedContextPolicy } from '../config/resolvedContextPolicy.ts';
import type { RetrievalContextPolicy } from '../context/retrievalContextPort/retrievalContextPolicy.ts';
import type { ContextCacheReadoutStore } from './contextCacheReadout/contextCacheReadoutStore.ts';
import type { ToolResultBudgetReadoutStore } from './toolResultBudgetReadout/toolResultBudgetReadoutStore.ts';

import type { ModelPort } from '../model/model.ts';
import type { ToolPort } from '../tool/tool/toolPort.ts';
import type { StoragePort } from '../memory/storage/storagePort.ts';
import type { EventPort } from '../runtime/eventPort.ts';
import type { SandboxPort } from '../runtime/sandbox/sandboxPort.ts';
import type { ApprovalPort } from '../runtime/approval/approvalPort.ts';
import type { EscalationPort } from '../runtime/escalation/escalationPort.ts';
import type { ToolGatePort } from '../runtime/toolGatePort.ts';
import type { TestCommandRunner } from '../runtime/testCommandRunner.ts';
import type { ToolResourceGatePort } from '../runtime/toolResourceGatePort.ts';
import type { SupervisorPort } from '../runtime/supervisor/supervisorPort.ts';
import type { ToolResultSpillerPort } from '../context/toolResultSpillerPort.ts';
import type { ProjectInstructionsLoaderPort } from '../context/projectInstructionsLoaderPort.ts';
import type { WorkspaceSnapshotPort } from '../tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import type { AttachmentSpillPort } from '../context/attachmentSpillPort.ts';
import type { ToolDiscoveryPort } from '../tool/toolDiscoveryPort.ts';
import type { RetrievalPort } from '../retrieval/retrievalPort.ts';
import type { TurnDiffTrackerPort } from '../runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { WorkflowMemoryPort } from '../memory/workflowMemory/workflowMemoryPort.ts';
import type { ToolHookRunnerPort } from '../tool/toolHookRunnerPort.ts';
import type { LongTermMemoryPort } from '../memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryExtractorPort } from '../memory/memoryExtractor/memoryExtractorPort.ts';
import type { ContainerPort } from '../runtime/containerPort.ts';
import type { AuditRecorderFactoryPort } from '../receipts/auditRecorderFactoryPort.ts';
import type { AuthorizationLedgerFactoryPort } from '../receipts/authorizationLedgerFactoryPort.ts';
import type { McpToolObserverFactoryPort } from '../mcp/mcpToolObserverFactoryPort.ts';
import type { RetrievalContextSupplyFactoryPort } from '../context/retrievalContextSupplyFactoryPort.ts';
import type { RepoMapInjectorFactoryPort } from '../context/repoMapInjectorFactoryPort.ts';
import type { McpCtaContextPort } from '../mcp/mcpCtaContextPort.ts';
import type { HostFacade } from '../host/hostFacade.ts';
import type { NativeToolRunner } from '../native/nativeToolRunner.ts';
import type { ToolInputSink } from '../tool/toolInputSink.ts';
import type { EmbeddingPort } from '../model/embedding/embeddingPort.ts';
import type { EvolutionController } from '../runtime/evolution.ts';
import type { BudgetDegradeSignal } from '../model/budgetDegrade/budgetDegradeSignal.ts';
import type { CompletionGateFactory } from '../runtime/completionGate/completionGateFactory.ts';
import type { ReviewPort } from '../tool/review.ts';
import type { SkillPreapprovalPort } from '../security/skillPreapprovalPort.ts';
import type { RuntimeFlagsPort } from '../runtime/runtimeFlagsPort.ts';
import type { TaintEvaluatorPort } from '../security/contextTaint/taintEvaluatorPort.ts';
import type { CtaAttestationBuilderPort } from '../security/contextTaint/ctaAttestationBuilderPort.ts';
import type { ConformalSnapshotIdPort } from '../security/conformalSnapshotIdPort.ts';
import type { DelegationChainPort } from '../runtime/delegation/delegationChainPort.ts';
import type { CacheHitRateWatchPort } from '../telemetry/cacheHitRate/cacheHitRateWatchPort.ts';
import type { ToolIntentMode } from '../security/toolIntent/toolIntentMode.ts';
import type { PolicySnapshotBuilderPort } from '../governance/policySnapshotBuilderPort.ts';
import type { CalibrationUnitsJournalPort } from '../receipts/calibrationUnits/calibrationUnitsJournalPort.ts';

/**
 * AttestKernel 运行时契约（端口注入版）。
 *
 * 原 `composition/runtime.ts` 中的 `AttestRuntime` 接口在 `--queue` 解耦收尾时外迁到
 * `ports/composition`，以便 `ports` 层不再隐式耦合 `core`/`adapters` 的具体实现类型。字段类型
 * 已统一为端口契约（`ToolGatePort` / `ContainerPort` / `TurnDiffTrackerPort` / `ToolHookRunnerPort` 等），
 * 仅保留 `context` / `search` / `native` 等非禁域类型。
 */
export interface AttestRuntime {
  /** 已解析配置（端口注入版）。 */
  readonly config: ResolvedConfig;
  /**
   * 核心运维旋钮的启动期快照（阶段 1 / M1）：组合根在 `createRuntime` 里解析一次并冻结。
   *
   * 核心消费者（Agent / StepToolExecutor / StepContextBuilder / SessionInjector / LoopGuard 等）
   * 一律读这份注入快照，不再在运行时调用 `RuntimeFlags.fromProcess()` 重读 env——进程 env
   * 在运行期变化不再暗改主循环。缺省 undefined 时按**确定性空表**兜底（全部旋钮落默认口径，
   * 阶段4-d-5：core 不再读进程 env）——嵌入方要生效 `ATTESTKERN_*` 旋钮请注入 flags。
   */
  readonly flags?: RuntimeFlagsPort | undefined;
  /**
   * 启动期进程环境快照（阶段2步骤4子项3；组合根冻结一次注入）。
   *
   * core 消费者（Agent 的 `withSnapshot`）只读这份快照，不再自行调 `KernelEnv.current()`——
   * 运行期真实 process.env 变化不暗改主循环。缺省 undefined 时消费者回退当前 env 取快照，
   * 以保持直接构造 AttestRuntime 的测试夹具/嵌入方零破坏（该兜底只在组合根之外发生）。
   */
  readonly envSnapshot?: NodeJS.ProcessEnv | undefined;
  /**
   * 上下文工程策略解析快照（阶段4-d-6-a，ADR-007）：组合根在 `createRuntime` 里对配置段
   * `resolve` 一次注入，core 只消费注入值，不再 import 配置校验器实现。缺省 undefined 时
   * core 按确定性出厂口径兜底（阶梯全关 + 无门限，见 core/configPolicyDefaults）——直接
   * 构造 runtime 的夹具/嵌入方要生效 `contextPolicy` 配置段请注入解析结果。
   */
  readonly contextPolicy?: ResolvedContextPolicy | undefined;
  /**
   * 检索供给策略解析快照（阶段4-d-6-a，ADR-007）：组合根解析注入；缺省 undefined 时 core
   * 按确定性出厂口径兜底（mode off，检索供给关闭）——与旧「配置段缺省」行为逐值一致。
   */
  readonly retrievalContextPolicy?: RetrievalContextPolicy | undefined;
  /** 模型端口。 */
  readonly model: ModelPort;
  /** 工具端口。 */
  readonly tools: ToolPort;
  /** 存储端口（记忆 / 状态持久化）。 */
  readonly storage: StoragePort;
  /** 事件总线端口。 */
  readonly events: EventPort;
  /** 沙箱端口（命令执行隔离）。 */
  readonly sandbox: SandboxPort;
  /** 审批端口（#77 计划门禁 / 沙箱联动）。 */
  readonly approvals: ApprovalPort;
  /** 升级审批端口（#G3/G4）：沙箱拒绝时咨询，决定是否提权重试。 */
  readonly escalation: EscalationPort;
  /** 提权后的复核沙箱（#G3/G4，默认无沙箱）：escalate 裁决后以此复核放行。 */
  readonly elevatedSandbox: SandboxPort;
  /** 统一门禁（审批 + 沙箱 + 计划态，#77 计划门禁在此生效）：StepRunner 与 run_code 共用。 */
  readonly gate: ToolGatePort;
  /**
   * 技能预授权台账（R7 / SEP-2640 `allowed-tools`，可选）：受信技能声明的工具免人工审批。
   * 由 `SessionInjector` 每回合登记本回合注入的技能，门禁在审批前查询。
   * 缺省 undefined ⇒ 零行为变更（声明了也不会少一次弹框）。
   */
  readonly skillPreapproval?: SkillPreapprovalPort | undefined;
  readonly verificationRunner?: TestCommandRunner | undefined;
  /**
   * 工具级资源域闸（2026-10-28，BLOCKERS §5）：跨会话互斥浏览器等宿主资源。
   * **进程级单例**（全会话共享锁表）由组合根持有；`ATTESTKERN_TOOL_DOMAIN_LOCKS=0` 关闭。
   */
  readonly toolResourceGate: ToolResourceGatePort;
  /** 航天级监督内核（I-P0-3）：健康监控 + Safe mode 分级降级，运行时装配注入主循环。 */
  readonly supervisor?: SupervisorPort | undefined;
  /**
   * 工作区文件快照端口（可选，2026-12-12 CR3）：检查点回滚日志的**文件侧恢复**要靠它。
   *
   * 为什么必须由组合根注入：检查点回滚日志可能由带文件快照的实例写下（checkpoint 工具），
   * 而崩溃后的自动恢复发生在 `Agent.resume` 里——core 不能反向依赖 `adapters`，
   * 只有组合根知道该用哪个快照实现。缺省 undefined ⇒ 纯事件检查点（行为不变），
   * 但**带文件快照**的回滚日志会恢复失败（fail-closed 报 NOT_CONFIGURED）。
   */
  readonly workspaceSnapshot?: WorkspaceSnapshotPort | undefined;
  /** 工具结果外溢器（#74）：超大输出落后端，只留有界预览。 */
  readonly spiller: ToolResultSpillerPort;
  /** 附件内存外置端口（2026-10-23，可选）：记录事件前把大附件写盘，内存只留 path。 */
  readonly attachmentSpiller?: AttachmentSpillPort | undefined;
  /** 工具发现寄存器（#M1）：tool_search 命中后登记，StepRunner 据此装载延迟加载工具。 */
  readonly discovery: ToolDiscoveryPort;
  /** 检索端口（#M2）：会话历史事件索引供 memory_search 检索，实现跨长对话 recall。 */
  readonly retrieval: RetrievalPort;
  /** 回合级变更追踪器（#M5）：回合结束时产出 unified diff；关闭时为 undefined。 */
  readonly turnDiff?: TurnDiffTrackerPort | undefined;
  /** 工具钩子运行器（#M5）：变更追踪钩子在此注册，由 StepRunner 执行。 */
  readonly hooks?: ToolHookRunnerPort | undefined;
  /** 长期记忆端口（#S28）：跨会话持久 fact 存储，recall 工具与回合末蒸馏共用。 */
  readonly longTermMemory: LongTermMemoryPort;
  /** 长期记忆蒸馏器（#S28，可选）：模型存在且未关自动沉淀时非空，回合末由 TurnRunner 调用。 */
  readonly memoryExtractor?: MemoryExtractorPort | undefined;
  /** Workflow Memory（P4，可选）：成功回合自动沉淀、下一回合按任务召回注入。 */
  readonly workflowMemory?: WorkflowMemoryPort | undefined;
  /** 服务容器端口（组合根注册中心，供自定义扩展查询）。 */
  readonly container: ContainerPort;
  /**
   * 审计记录器工厂（阶段3步骤3.2-b）：core 在会话/回合构造期从 sink 恢复审计链，
   * 只认本端口，不 import `AuditRecorder` 实现。由组合根装配，测试可注入 fake 隔离。
   * auditRecords 开启但本工厂缺失时 core fail-closed（不静默跳过审计）。
   * 同步/append-only/断链 fail-closed 语义见 ADR-006。
   */
  readonly auditRecorderFactory?: AuditRecorderFactoryPort | undefined;
  /**
   * 单次授权台账工厂（阶段3步骤3.2-c）：core 只认本端口，不 import `AuthorizationLedger` 实现。
   * 由组合根装配；审计开启但工厂缺失时 core fail-closed，不静默跳过单次授权。
   */
  readonly authorizationLedgerFactory?: AuthorizationLedgerFactoryPort | undefined;
  /**
   * MCP 会话审计观察者工厂（阶段3步骤3.4-c3-c）：`McpHttpAssembly` 缺省路径据此把外部工具调用
   * 接进会话事件流 + 审计链，只认本端口，不 import kernel 的 AppendOnlyEventLog/SessionRecorder/
   * AuditRecorder 实现。由组合根装配；`toolObserver` 缺省且本工厂缺失时 fail-closed（不静默跳过审计）。
   */
  readonly mcpToolObserverFactory?: McpToolObserverFactoryPort | undefined;
  /**
   * 检索供给工厂（阶段4-d-3，ADR-007 第 2 类）：core 装配回合检索供给时只认本端口，
   * 不 import `RetrievalContextSupply`/改写/精排实现。由组合根装配（捕获模型端口）；
   * 供给启用（mode ≠ off）而本工厂缺失时 core fail-closed（NOT_CONFIGURED，不静默跳过）。
   */
  readonly retrievalContextSupplyFactory?: RetrievalContextSupplyFactoryPort | undefined;
  /**
   * repo-map 注入器工厂（阶段4-d-3-c，ADR-007 第 2 类）：core 装配每回合 repo-map 注入器时
   * 只认本端口，不 import `RepoMapInjector` 实现。由组合根装配；注入启用
   * （repoMapEnabled ≠ false 且工作区根在位）而本工厂缺失时 core fail-closed（NOT_CONFIGURED）。
   */
  readonly repoMapInjectorFactory?: RepoMapInjectorFactoryPort | undefined;
  /**
   * MCP CTA 请求级上下文端口（阶段3步骤3.4-c3-e）：`McpServersBridge.startFromRuntime` 据此把
   * 同一份 AsyncLocalStorage 上下文注入全部 MCP 连接器/适配器（CTA 信封经 fetch 头传播）。
   * 由组合根装配单一实例；缺省 undefined 时桥接走 no-op 直连（无信封，行为不变）。
   */
  readonly mcpCtaContext?: McpCtaContextPort | undefined;
  /**
   * 污点评估端口（阶段4-d-6-b，ADR-007 第 3 类）：CTA 的污点折叠/效果类/step-up 判定唯一入口。
   * 由组合根装配（实现依赖 `node:crypto`）；CTA 启用而缺注入时 core fail-closed（NOT_CONFIGURED）。
   */
  readonly taintEvaluator?: TaintEvaluatorPort | undefined;
  /**
   * CTA 信封构建端口（阶段4-d-6-b，ADR-007 第 3 类）：污点快照 → 签名信封。
   * 由组合根装配；CTA 启用而缺注入时 core fail-closed（NOT_CONFIGURED）。
   */
  readonly ctaAttestationBuilder?: CtaAttestationBuilderPort | undefined;
  /**
   * 委托链复核端口（阶段4-d-6-b，ADR-007 第 3 类）：工具层委托门只认本端口。
   * 由组合根装配；携带委托令牌复核而缺注入时 core fail-closed（NOT_CONFIGURED）。
   */
  readonly delegationChain?: DelegationChainPort | undefined;
  /**
   * 共形快照 id 端口（阶段4-d-6-b，ADR-007 第 3 类）：AAT 决策记录的 calibrationSnapshotId 计算。
   * 由组合根装配；存在共形证据而缺注入时 core fail-closed（NOT_CONFIGURED）。
   */
  readonly conformalSnapshotId?: ConformalSnapshotIdPort | undefined;
  /**
   * 宿主能力门面（阶段3步骤3.4-c3-f）：协议层取用内核基础设施（日志/ID/环境/限制/归属目录/
   * 端口/进程/鉴权/挂起请求/恢复现场）的唯一合法边，取代 kernel/protocolsSupport.ts 支撑面。
   * 由组合根装配全部真实能力；协议层按类只取所需子端口。缺省 undefined 时协议入口 fail-closed
   * （显式注入 fake/test host 的夹具除外），不得静默退回支撑面。
   */
  readonly host?: HostFacade | undefined;
  /** 原生后端（FFI #66）：非空时工具执行路由到 Rust 内核；内核不可用则置空以回退 TS 路径。 */
  readonly native?: NativeToolRunner | undefined;
  /** 失败自纠建议器（R32，可选）：ENOENT 族失败文案注入工作区近似路径候选。 */
  readonly failureAdvisor?: import('../tool/pathSuggestionPort.ts').PathSuggestionPort | undefined;
  /**
   * 工具输入实时观察端口（#B3）：模型流式生成的工具参数增量经此端口推给 UI。
   * 可选；子代理等不需实时渲染的场景留空（undefined → StepRunner 走 generate 路径）。
   */
  readonly live?: ToolInputSink | undefined;
  /**
   * 语义嵌入端口（U3 混合检索，可选）：注入后 repo-map 走「BM25 ∪ 语义向量 RRF」混合路径。
   * 由 ConfigFactory 在 semanticRecall 段（或 env ATTESTKERN_SEMANTIC_RECALL=1 别名）请求时构造并注入；
   * 默认 undefined（纯 BM25、零开销）。
   */
  readonly embedding?: EmbeddingPort | undefined;
  /** 进化闭环控制器（P1，可选）：注入后 Agent 任务完成后可在 fail-closed 门禁下跑发现→评估→晋升；缺省 undefined，零破坏。 */
  readonly evolution?: EvolutionController | undefined;
  readonly evolutionCycle?: (sessionId: string, turn?: { turnId: string; signal: AbortSignal }) => ReturnType<EvolutionController['cycle']>;
  /**
   * 预算降级信号端口（P5 自动降档，可选）：由 ConfigFactory 桥 `costBudget` 注入；非空时
   * `StepContextBuilder` 在软阈值越过后收敛检索预算（缩 fileK / 关语义路）。缺省 undefined，零破坏。
   */
  readonly budgetDegrade?: BudgetDegradeSignal | undefined;
  /**
   * 上下文缓存读数台账（M64，可选）：`Agent` 回合收尾写最近一次 provider 缓存读数，
   * `KernelSentinel` context 分区读。缺省 undefined = 哨兵不呈现缓存读数（absent）。
   */
  readonly contextCacheReadout?: ContextCacheReadoutStore | undefined;
  /**
   * 工具结果预算读数台账（M94，可选）：`Agent` 回合收尾写最近一次回合级预算读数
   * （spill/trim/snip 三面统一账目），`KernelSentinel` context 分区读。
   * 缺省 undefined = 哨兵不呈现预算读数（absent）。
   */
  readonly toolResultBudgetReadout?: ToolResultBudgetReadoutStore | undefined;
  /**
   * 回合完成闸门工厂（A1 收口，可选）：由组合根注入实现（核心只认端口），`Agent` 每个回合调用一次
   * 决定本回合用哪种闸门。缺省 undefined＝不设闸门（旧行为；子代理运行时即如此）。
   */
  readonly completionGateFactory?: CompletionGateFactory | undefined;
  /** 独立审查端口（VER-06，可选）：`ATTESTKERN_REVIEW_BLOCK=1` 时由组合根注入。 */
  readonly reviewer?: ReviewPort | undefined;
  /**
   * 常驻指令加载器（阶段2 步骤2）：由组合根构造、持有实例级有界缓存，owner = Runtime。
   * 缺省时 StepContextBuilder 回退到无缓存加载，保持直接构造 runtime 的测试夹具零破坏。
   */
  readonly projectInstructionsLoader?: ProjectInstructionsLoaderPort | undefined;
  /**
   * 缓存命中率坍塌观测器（阶段4-d-7，可选）：由组合根按生效门限构造注入，core 只认端口。
   * 缺省 undefined＝关闭观测（与门限未配置同语义，零行为变更）。
   */
  readonly cacheHitRateWatch?: CacheHitRateWatchPort | undefined;
  /**
   * 工具意图策略模式（阶段4-d-7）：组合根启动时解析 env 一次注入；core 只消费快照。
   * 缺省 undefined = 出厂口径 shadow（与未配置 env 同语义）。
   */
  readonly intentPolicyMode?: ToolIntentMode | undefined;
  /** 策略快照构建端口（阶段4-d-7）：组合根注入；缺注入时审计链快照构建 fail-closed。 */
  readonly policySnapshotBuilder?: PolicySnapshotBuilderPort | undefined;
  /** 校准单元增量台账（阶段4-d-7）：组合根注入的有状态服务，缺省退回全量快照。 */
  readonly calibrationUnitsJournal?: CalibrationUnitsJournalPort | undefined;
  /**
   * 释放运行时持有的外部进程/句柄（LSP 语言服务器等；2026-11-10 生命周期收尾）。
   *
   * `AttestKernel.close()` 会调用它；直接 `Runtime.createRuntime()` 的嵌入方也应调用。
   * 实现须幂等（重复调用只释放一次）。
   */
  readonly dispose?: (() => Promise<void>) | undefined;
}
