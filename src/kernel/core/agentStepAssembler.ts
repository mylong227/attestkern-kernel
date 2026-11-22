import type { OmniHarnessRuntime } from '../../contracts/ports/composition/omniHarnessRuntime.ts';
import type { CapFlowPort } from '../../contracts/ports/security/capflow.ts';
import type { CompletionGate } from '../../contracts/ports/runtime/completionGate.ts';
import type { TokenEstimatorCalibrator } from '../context/tokenEstimatorCalibrator.ts';
import { CalibrationUnitsJournal } from '../security/calibrationUnitsJournal.ts';
import type { CheckpointManagerPort } from '../../contracts/ports/runtime/checkpointManager.ts';
import type { LongHorizonCoordinator } from './longHorizonCoordinator.ts';
import type { SessionRecorder } from './sessionRecorder.ts';
import type { CancellationToken } from './loop/cancellationToken.ts';
import type { EventPersister } from './loop/eventPersister.ts';
import type { ReasoningEffort } from '../util/reasoningBudget.ts';
import type { EffectJournal } from './effectJournal.ts';
import type { AuthorizationLedger } from '../receipts/authorizationLedger.ts';
import type { SteeringQueue } from './steering/steeringQueue.ts';
import { StepRunner } from './stepRunner.ts';
import { TurnRunner } from './turnRunner.ts';
import { AgentCompactor } from './agentCompactor.ts';
import { AgentLimits } from './agentLimits.ts';
import { LoopGuard } from './loop/loopGuard.ts';
import { TurnCostEnvelope } from './loop/turnCostEnvelope.ts';
import { RetrievalContextConfigValidator } from '../config/retrievalContextConfigValidator.ts';
import { ContextPolicyConfigValidator } from '../config/contextPolicyConfigValidator.ts';
import { RetrievalContextSupply } from '../context/retrievalContextSupply.ts';
import { ModelQueryRewriter } from '../context/modelQueryRewriter.ts';
import { ModelReranker } from '../context/modelReranker.ts';
import { ToolResultBudgetMeter } from '../observability/toolResultBudgetMeter.ts';
import { SessionScopedState } from './session/sessionScopedState.ts';

/** 装配依赖束（Agent 侧协作者单例；`this.*` 的显式形态）。 */
export interface AgentStepAssemblerDeps {
  /** 运行时组合根（全部端口与 ResolvedConfig）。 */
  readonly runtime: OmniHarnessRuntime;
  /** 能力数据流防火墙（M59；off/未配置为 undefined）。 */
  readonly capflowAssessor: CapFlowPort | undefined;
  /** 继承指令信道原文（M106，可选）：委托边显式携带的父代 task；根会话恒 undefined。 */
  readonly capflowInheritedTask?: string | undefined;
  /** token 估算校准器（CTX-02，会话级单例）。 */
  readonly calibration: TokenEstimatorCalibrator;
  /** 校准单元 sidecar 增量状态（M47，会话级单例）。 */
  readonly calibrationUnitsJournal: CalibrationUnitsJournal;
  /** repo-map 注入开关（env OMNI_REPO_MAP=0 由装配层置 false）。 */
  readonly repoMapEnabled: boolean;
  /** reviewer 阻断开关（VER-06；OMNI_REVIEW_BLOCK=1）。 */
  readonly reviewBlock: boolean;
  /** 自动检查点管理器（LR-06；每 20 步落一次事件检查点）。 */
  readonly autoCheckpoints: CheckpointManagerPort;
  /** 长时程协议协调器（完成闸门外层检查清单）。 */
  readonly longHorizon: LongHorizonCoordinator;
  /** 插话队列（TurnRunner 的 take 回调）。 */
  readonly steering: SteeringQueue;
}

/**
 * 单步/回合装配器（R7 上帝类收口，从 `Agent.buildTurnRunner` 按职责缝整体外移）：
 * `StepRunner` + `TurnRunner` 的**纯装配**——把运行时组合根的端口束按声明式策略
 * 接成回合执行器。装配不含编排（编排仍归 `Agent.continueSession`）、不含收尾
 * （收尾归 `AgentTurnFinalizer`）。
 *
 * 行为不变承诺：装配体逐字搬迁（`this.*` → `deps.*`），既有测试为准。
 */
export class AgentStepAssembler {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 装配一个回合执行器。
   * @param deps Agent 侧协作者束（运行时组合根 + 会话级单例）。
   * @param turn 回合输入（记录器 / 取消令牌 / 持久化器 / 推理强度 / 审计绑定 / 台账）。
   * @returns 装配好的 TurnRunner。
   */
  public static assemble(
    deps: AgentStepAssemblerDeps,
    turn: {
      readonly recorder: SessionRecorder;
      readonly cancel: CancellationToken;
      readonly persister: EventPersister;
      readonly reasoningEffort: ReasoningEffort | undefined;
      readonly policySnapshotHash: string;
      readonly effectJournal: EffectJournal | undefined;
      readonly authorizationLedger: AuthorizationLedger | undefined;
      /** 会话级跨回合状态（缺省自建；直接构造装配的测试形态零行为变更）。 */
      readonly sessionState?: SessionScopedState | undefined;
    },
  ): TurnRunner {
    const { recorder, cancel, persister, reasoningEffort, policySnapshotHash, effectJournal, authorizationLedger } = turn;
    const sessionState = turn.sessionState ?? new SessionScopedState();
    // 压缩器先建为局部量：M60 检索供给要共享它的 TokenEstimator（消并行缓存栈，M8-P2 纪律）。
    const compactor = AgentCompactor.build(deps.runtime, deps.calibration);
    // M60 检索供给：配置开启才构造（off ⇒ undefined ⇒ 零行为变更）。归 StepRunnerDeps
    // （与 capflow 同课：spread 透传绕过 TS 超属性检查）。审计出口接 recorder——
    // 机读留证（docIds/分数/丢弃计数）落事件日志，投影侧按 `OMNI_RETRIEVAL_V1` 标记剔除。
    const retrievalPolicy = RetrievalContextConfigValidator.resolve(deps.runtime.config.retrievalContext);
    const retrievalContext =
      retrievalPolicy.mode === 'off'
        ? undefined
        : new RetrievalContextSupply({
            retrieval: deps.runtime.retrieval,
            policy: retrievalPolicy,
            estimatorOf: (text) => compactor.estimatorOf().estimate(text),
            ...(deps.runtime.budgetDegrade !== undefined
              ? { budgetDegrade: deps.runtime.budgetDegrade }
              : {}),
            // M40/工具面同款口径：弱证据阈值覆盖透传（review-r5 P2-4），供给面不另设基线。
            ...(deps.runtime.config.promptInjectionGuardThresholds !== undefined
              ? { thresholds: deps.runtime.config.promptInjectionGuardThresholds }
              : {}),
            // M66 查询改写：rewriter=model 才接（off 缺省零行为）。
            ...(retrievalPolicy.rewriter === 'model'
              ? { rewriter: new ModelQueryRewriter(deps.runtime.model) }
              : {}),
            // M67 检索精排：rerank=model 才接（off 缺省零行为；降档时供给侧跳过）。
            ...(retrievalPolicy.rerank === 'model'
              ? { reranker: new ModelReranker(deps.runtime.model) }
              : {}),
            audit: (report) => {
              recorder.system(RetrievalContextSupply.encodeReport(report));
              // M68 注入面回授：有片段注入上下文 ⇒ 台账授予 injected-untrusted 能力
              // （独立于工具执行来源；幂等）。丢弃/跳过不算注入（内容未进注意力）。
              if (report.injected.length > 0) {
                deps.capflowAssessor?.observeInjection?.();
              }
            },
          });
    // M63 上下文工程策略：解析降档阶梯（缺省两级全关 = 当前行为快照；解析与校验同源）。
    const contextPolicy = ContextPolicyConfigValidator.resolve(deps.runtime.config.contextPolicy);
    const step = new StepRunner({
      model: deps.runtime.model,
      // M59 能力数据流防火墙：Agent 持有的 assessor（off/未配置为 undefined，零行为变更）。
      // 归 StepRunnerDeps——执行器在审批门之前读它（放错进 TurnRunner 字面量的教训见
      // 原 PLAN-2026-11-R4 实施记录（随 R22 文档清偿退役——git 历史可溯）：spread 透传绕过了 TS 超属性检查，机检后才暴露）。
      ...(deps.capflowAssessor !== undefined ? { capflow: deps.capflowAssessor } : {}),
      // M106 继承指令信道：委托边显式携带的父代 task（根会话 undefined = 不传，零行为）。
      ...(deps.capflowInheritedTask !== undefined
        ? { capflowInheritedTask: deps.capflowInheritedTask }
        : {}),
      // M60 检索供给：off/未配置为 undefined，零行为变更。
      ...(retrievalContext !== undefined ? { retrievalContext } : {}),
      // M63 降档阶梯（声明式策略；缺省两级全关 = 当前行为快照）。
      contextPolicy,
      tools: deps.runtime.tools,
      approvals: deps.runtime.approvals,
      sandbox: deps.runtime.sandbox,
      gate: deps.runtime.gate,
      toolResourceGate: deps.runtime.toolResourceGate,
      supervisor: deps.runtime.supervisor,
      recorder,
      sessionId: recorder.sessionId(),
      // M94：回合级预算计量器（spill + trim/snip 统一账目）——每回合新建，随 StepRunner 生命周期回收。
      budgetMeter: new ToolResultBudgetMeter(),
      // M92：会话级状态由 Agent 的 SessionStateStore 持有（无静态注册表；Agent 间隔离）。
      sessionState,
      compactor,
      calibrator: deps.calibration,
      // M45 校准自主性观测口 + M47 共形证据源：enabled 时由组合根装配（同一实例）。
      ...(deps.runtime.config.calibratedApproval !== undefined
        ? {
            calibration: deps.runtime.config.calibratedApproval,
            conformalEvidence: deps.runtime.config.calibratedApproval,
            calibrationUnitsJournal: deps.calibrationUnitsJournal,
          }
        : {}),
      fragments: deps.runtime.config.fragments,
      native: deps.runtime.native,
      spiller: deps.runtime.spiller,
      // M19-c：过载降级装配——config.fallbackModel 注入 StepRunner（LR-04 消费点首次接通）。
      ...(deps.runtime.config.fallbackModel !== undefined
        ? { fallbackModel: deps.runtime.config.fallbackModel }
        : {}),
      // M19-e：工具看门狗（缺省 600000，0 = 关闭）。
      toolCallTimeoutMs: deps.runtime.config.toolCallTimeoutMs,
      ...(deps.runtime.attachmentSpiller !== undefined
        ? { attachmentSpiller: deps.runtime.attachmentSpiller }
        : {}),
      discovery: deps.runtime.discovery,
      escalation: deps.runtime.escalation,
      elevatedSandbox: deps.runtime.elevatedSandbox,
      hooks: deps.runtime.hooks,
      live: deps.runtime.live,
      promptInjectionGuard: deps.runtime.config.promptInjectionGuard,
      promptInjectionGuardWeakPolicy: deps.runtime.config.promptInjectionGuardWeakPolicy,
      promptInjectionGuardThresholds: deps.runtime.config.promptInjectionGuardThresholds,
      reasoningEffort,
      // 单次输出上限（env 可选）：给长会话一个成本上界；未设则端点默认。
      maxOutputTokens: AgentLimits.maxOutputTokens(),
      // U2：repo-map 上下文注入。默认开；env OMNI_REPO_MAP=0 关闭（不增 config schema，避免破 fail-closed 校验）。
      workspaceRoot: deps.runtime.config.workspaceRoot,
      repoMapEnabled: deps.repoMapEnabled,
      // P2.2 单例收敛：引擎实例由组合根（memoryStackAssembler）构造，经 ResolvedConfig 注入。
      repoMapContext: deps.runtime.config.repoMapContext,
      // U3 混合检索：仅当运行时注入了 embedding（semanticRecall 段或 env 别名构造适配器）才走混合路径。
      embedding: deps.runtime.embedding,
      // P5 自动降档：预算计量桥成的只读端口；非空且置位时 StepContextBuilder 收敛检索预算。
      budgetDegrade: deps.runtime.budgetDegrade,
      // V2：取消信号贯穿模型请求（cancel() → fetch 中断）。
      signal: cancel.toAbortSignal(),
      // 上下文窗口：容量快照的百分比分母（env OMNI_CONTEXT_WINDOW 优先 → 模型名表 → 缺省）。
      contextWindowTokens: AgentCompactor.resolveContextWindow(deps.runtime),
      // 外置附件根：相对 path 由 ContextAssembler 按 sessions 目录拼绝对路径水合。
      attachmentRoot: deps.runtime.storage.location,
      // P0 AAT：执行前决策记录（库级默认关；OmniKernel.create 缺省开）。
      auditRecords: deps.runtime.config.auditRecords === true,
      policySnapshotHash,
      ...(deps.runtime.config.auditPrincipal !== undefined
        ? { auditPrincipal: deps.runtime.config.auditPrincipal }
        : {}),
      // P0 CTA：污点隔离模式 + 可选 step-up 端口 + 签名身份。
      ctaMode: deps.runtime.config.ctaMode,
      ...(deps.runtime.config.ctaStepUp !== undefined
        ? { ctaStepUp: deps.runtime.config.ctaStepUp }
        : {}),
      ...(deps.runtime.config.identity !== undefined
        ? { ctaSigner: deps.runtime.config.identity }
        : {}),
      ...(effectJournal !== undefined ? { effectJournal } : {}),
      ...(authorizationLedger !== undefined ? { authorizationLedger } : {}),
    });
    return new TurnRunner({
      stepRunner: step,
      recorder,
      maxSteps: deps.runtime.config.maxSteps,
      turnDiff: deps.runtime.turnDiff,
      longTerm: deps.runtime.longTermMemory,
      extractor: deps.runtime.memoryExtractor,
      loopGuard: LoopGuard.fromEnv(),
      // 增量持久化器：EventPersister 由 continueSession 创建并管理生命周期，
      // TurnRunner 只在每步调 schedule()——但构造签名要实例，故由调用方显式传入
      // （2026-09-22：不再读 `this.currentPersister` 单字段，避免并发回合互相覆盖）。
      persister,
      // V2.1 token 预算（B4）：config 优先，env OMNI_TURN_TOKEN_BUDGET 兜底，均缺省关闭。
      tokenBudget: AgentLimits.tokenBudget(deps.runtime.config.turnTokenBudget),
      // M57 回合成本信封：配置 turnCostEnvelopeUsd > 0 且预算计量桥端口在位（有 spentUsd
      // 读数）才构造——二者缺一信封关闭（absent 如实，不假装拦截）。
      ...(deps.runtime.config.turnCostEnvelopeUsd !== undefined &&
        deps.runtime.config.turnCostEnvelopeUsd > 0 &&
        deps.runtime.budgetDegrade !== undefined
        ? {
            turnCostEnvelope: new TurnCostEnvelope(
              deps.runtime.budgetDegrade,
              deps.runtime.config.turnCostEnvelopeUsd,
            ),
          }
        : {}),
      // 完成闸门（A1 收口）：实现由**组合根**经端口注入（`runtime.completionGateFactory`），
      // core 不认识任何具体闸门——写时自验证已启用则读它的结论；未启用则回合末尾现跑一次
      // （显式 enabled:false 才两者皆无）。缺省未注入＝不设闸门（旧行为）。
      // 长时程任务在其外层再包一道收尾检查清单（配置了 verifyCommand 且未通过 → 注入一次）。
      completionGate: AgentStepAssembler.buildCompletionGate(
        deps.runtime,
        deps.longHorizon,
        recorder.sessionId(),
      ),
      // P4：成功轨迹自动沉淀/下一回合召回；runtime 未注入即零行为。
      workflowMemory: deps.runtime.workflowMemory,
      // LR-06：每 20 步自动落一次事件检查点（无文件快照；文件面仍由 checkpoint 工具负责）。
      autoCheckpoints: deps.autoCheckpoints,
      // VER-06：reviewer 默认注入（Runtime 装配）；这里只决定 blocker/major 是否阻断。
      reviewer: deps.runtime.reviewer,
      reviewBlock: deps.reviewBlock,
      // 待办未完成时的一次纠偏（模型容易把“计划写完”当“任务做完”）。
      todo: deps.runtime.config.todo,
      // 软 token 预算：默认 5M（硬预算配置时取其 80%），只提醒收尾、不截断。
      softTokenBudget: AgentLimits.softTokenBudget(deps.runtime.config.turnTokenBudget),
      steering: () => deps.steering.take(recorder.sessionId()),
    });
  }

  /**
   * 组装完成闸门：组合根工厂产的既有闸门 + 长时程收尾检查清单（按会话决定是否包）。
   * @param runtime 运行时组合根。
   * @param longHorizon 长时程协调器。
   * @param sessionId 会话 id。
   * @returns 生效闸门；两者皆无时为 undefined。
   */
  private static buildCompletionGate(
    runtime: OmniHarnessRuntime,
    longHorizon: LongHorizonCoordinator,
    sessionId: string,
  ): CompletionGate | undefined {
    const inner = runtime.completionGateFactory?.({
      tools: runtime.tools,
      selfVerify: runtime.config.selfVerify,
      workspaceRoot: runtime.config.workspaceRoot,
    });
    const lastFailure = runtime.tools.lastFailure?.bind(runtime.tools);
    return longHorizon.checklistFor(sessionId, inner, lastFailure);
  }
}
