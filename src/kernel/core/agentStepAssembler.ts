import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { CompletionGate } from '../../contracts/ports/runtime/completionGate/completionGate.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import type { RetrievalContextPort } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { RepoMapInjectorPort } from '../../contracts/ports/context/repoMapInjectorPort.ts';
import type { ContextCompactor } from '../context/contextCompactor.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { RetrievalSupplyFormat } from '../util/retrievalSupplyFormat.ts';
import { ConfigPolicyDefaults } from './configPolicyDefaults.ts';
import { ToolResultBudgetMeter } from '../../foundation/toolResultBudgetMeter.ts';
import { AgentCompactor } from './agentCompactor.ts';
import { AgentLimits } from './agentLimits.ts';
import type { AgentStepAssemblerDeps } from "./agentStepAssembler/agentStepAssemblerDeps.ts";
import type { LongHorizonCoordinator } from './longHorizonCoordinator.ts';
import { LoopGuard } from './loop/loopGuard.ts';
import { TurnCostEnvelope } from './loop/turnCostEnvelope.ts';
import { SessionScopedState } from './session/sessionScopedState.ts';
import type { SessionRecorder } from './sessionRecorder.ts';
import { StepRunner } from './stepRunner.ts';
import { TurnPolicy } from './turn/turnPolicy.ts';
import { TurnRunner, type TurnCompletionServices, type TurnServices } from './turnRunner.ts';
export type { AgentStepAssemblerDeps } from "./agentStepAssembler/agentStepAssemblerDeps.ts";
import type { TurnInput } from "./agentStepAssembler/turnInput.ts";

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
    turn: TurnInput,
  ): TurnRunner {
    const { recorder, persister } = turn;
    const sessionState = turn.sessionState ?? new SessionScopedState();
    /** 配置七分区视图（一次构造；本方法内所有读取走分区，不再裸读 runtime.config）。 */
    const sections = ConfigSections.view(deps.runtime.config);
    // 压缩器先建为局部量：M60 检索供给要共享它的 TokenEstimator（消并行缓存栈，M8-P2 纪律）。
    const compactor = AgentCompactor.build(deps.runtime, deps.calibration);
    // M60 检索供给：配置开启才构造（off ⇒ undefined ⇒ 零行为变更）。归 StepRunnerDeps
    // （与 capflow 同课：spread 透传绕过 TS 超属性检查）。
    const retrievalContext = AgentStepAssembler.buildRetrievalContext(deps, sections, compactor, recorder);
    // U2 repo-map 注入器：组合根工厂按回合构造（关闭/未启用 = undefined，零行为变更）。
    const repoMap = AgentStepAssembler.buildRepoMapInjector(deps, sections);
    const step = AgentStepAssembler.buildStepRunner({
      deps,
      sections,
      turn,
      compactor,
      sessionState,
      ...(retrievalContext === undefined ? {} : { retrievalContext }),
      ...(repoMap === undefined ? {} : { repoMap }),
    });
    const policy = AgentStepAssembler.buildPolicy(sections, deps);
    const services: TurnServices = {
      persister,
      ...(deps.runtime.turnDiff !== undefined ? { turnDiff: deps.runtime.turnDiff } : {}),
      autoCheckpoints: deps.autoCheckpoints,
      ...(deps.runtime.longTermMemory !== undefined
        ? { longTerm: deps.runtime.longTermMemory }
        : {}),
      ...(deps.runtime.memoryExtractor !== undefined
        ? { extractor: deps.runtime.memoryExtractor }
        : {}),
      ...(deps.runtime.workflowMemory !== undefined
        ? { workflowMemory: deps.runtime.workflowMemory }
        : {}),
    };
    const completionGate = AgentStepAssembler.buildCompletionGate(
      deps.runtime,
      deps.longHorizon,
      recorder.sessionId(),
    );
    const completion: TurnCompletionServices = {
      ...(completionGate !== undefined ? { gate: completionGate } : {}),
      ...(deps.runtime.reviewer !== undefined ? { reviewer: deps.runtime.reviewer } : {}),
      reviewBlock: deps.reviewBlock,
      ...(sections.tools.todo !== undefined ? { todo: sections.tools.todo } : {}),
    };
    return new TurnRunner({
      stepRunner: step,
      recorder,
      policy,
      services,
      completion,
      steering: () => deps.steering.take(recorder.sessionId()),
    });
  }

  /**
   * 构造检索供给（M60）：配置 `off` 时返回 undefined（零行为变更）。
   *
   * 从 `assemble` 抽出（2026-12-12 CR P3-1）：单方法 189 行，混了「读配置 / 构造有副作用的
   * 协作者 / 绑 deps」三级抽象。本段只负责检索供给，审计出口接 recorder（机读留证落事件日志，
   * 投影侧按 `ATTESTKERN_RETRIEVAL_V1` 标记剔除）。
   * 阶段4-d-3（ADR-007 第 2 类）：core 不再现场 `new RetrievalContextSupply/ModelQueryRewriter/
   * ModelReranker`——经组合根装配的 `retrievalContextSupplyFactory` 端口构造（改写/精排实现
   * 由工厂按策略档位接入）；供给启用而工厂缺失 fail-closed（与审计工厂同课，不静默跳过）。
   * @param deps Agent 侧协作者束。
   * @param sections 配置分区视图。
   * @param compactor 压缩器（共享其 TokenEstimator）。
   * @param recorder 会话记录器（审计出口）。
   * @returns 检索供给；未启用为 undefined。
   */
  private static buildRetrievalContext(
    deps: AgentStepAssemblerDeps,
    sections: ReturnType<typeof ConfigSections.view>,
    compactor: ContextCompactor,
    recorder: SessionRecorder,
  ): RetrievalContextPort | undefined {
    // 阶段4-d-6-a（ADR-007）：策略解析是启动期服务——组合根 resolve 注入，core 只读快照；
    // 缺注入（直构夹具）按确定性出厂口径兜底，配置段不再暗改 core。
    const retrievalPolicy = deps.runtime.retrievalContextPolicy ?? ConfigPolicyDefaults.retrievalContext;
    if (retrievalPolicy.mode === 'off') {
      return undefined;
    }
    const supplyFactory = deps.runtime.retrievalContextSupplyFactory;
    if (supplyFactory === undefined) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        '检索供给已启用（mode ≠ off）但组合根未装配 retrievalContextSupplyFactory——core 只认端口，不现场构造实现',
      );
    }
    return supplyFactory.create({
      retrieval: deps.runtime.retrieval,
      policy: retrievalPolicy,
      estimatorOf: (text) => compactor.estimatorOf().estimate(text),
      ...(deps.runtime.budgetDegrade !== undefined
        ? { budgetDegrade: deps.runtime.budgetDegrade }
        : {}),
      // M40/工具面同款口径：弱证据阈值覆盖透传（review-r5 P2-4），供给面不另设基线。
      ...(sections.tools.promptInjectionGuardThresholds !== undefined
        ? { thresholds: sections.tools.promptInjectionGuardThresholds }
        : {}),
      audit: (report) => {
        recorder.system(RetrievalSupplyFormat.encodeReport(report));
        // M68 注入面回授：有片段注入上下文 ⇒ 台账授予 injected-untrusted 能力
        // （独立于工具执行来源；幂等）。丢弃/跳过不算注入（内容未进注意力）。
        if (report.injected.length > 0) {
          deps.capflowAssessor?.observeInjection?.();
        }
      },
    });
  }

  /**
   * 构造 repo-map 注入器（U2，阶段4-d-3-c）：关闭/无工作区根时返回 undefined（零行为变更）。
   *
   * 注入器由组合根装配的 `repoMapInjectorFactory` 端口按回合构造——core 不现场
   * `new RepoMapInjector`；注入启用而工厂缺失 fail-closed（与检索供给工厂同课）。
   * @param deps Agent 侧协作者束（读 repoMapEnabled / embedding / budgetDegrade）。
   * @param sections 配置分区视图（读 workspaceRoot / repoMapContext 引擎）。
   * @returns repo-map 注入器；关闭/未启用为 undefined。
   */
  private static buildRepoMapInjector(
    deps: AgentStepAssemblerDeps,
    sections: ReturnType<typeof ConfigSections.view>,
  ): RepoMapInjectorPort | undefined {
    if (deps.repoMapEnabled === false || sections.workspace.workspaceRoot === undefined) {
      return undefined;
    }
    const factory = deps.runtime.repoMapInjectorFactory;
    if (factory === undefined) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        'repo-map 注入已启用但组合根未装配 repoMapInjectorFactory——core 只认端口，不现场构造实现',
      );
    }
    return factory.create({
      workspaceRoot: sections.workspace.workspaceRoot,
      // 上面守卫已排除 disabled/无根，此处恒启用（options.enabled 缺省 true）。
      engine: sections.tools.repoMapContext,
      ...(deps.runtime.embedding !== undefined ? { embedding: deps.runtime.embedding } : {}),
      ...(deps.runtime.budgetDegrade !== undefined
        ? { budgetDegrade: deps.runtime.budgetDegrade }
        : {}),
    });
  }

  /**
   * 绑定 `StepRunner` 的依赖束（从 `assemble` 抽出的第二段）。
   *
   * 只做「端口 → StepRunnerDeps」的声明式绑定；条件字段一律用条件 spread（保持既有语义与
   * 零行为变更承诺：字段放错对象在编译期不可见，故分组集中在一处便于复核）。
   * @param input 装配输入（协作者束、分区视图、回合输入、压缩器、会话状态、可选检索供给）。
   * @returns 已绑定的步骤执行器。
   */
  private static buildStepRunner(input: {
    readonly deps: AgentStepAssemblerDeps;
    readonly sections: ReturnType<typeof ConfigSections.view>;
    readonly turn: TurnInput;
    readonly compactor: ContextCompactor;
    readonly sessionState: SessionScopedState;
    readonly retrievalContext?: RetrievalContextPort | undefined;
    readonly repoMap?: RepoMapInjectorPort | undefined;
  }): StepRunner {
    const { deps, sections, turn, compactor, sessionState, retrievalContext, repoMap } = input;
    const { recorder, cancel, reasoningEffort, policySnapshotHash, effectJournal, authorizationLedger } = turn;
    // M63 上下文工程策略：组合根解析注入（缺省两级全关 = 出厂口径快照；阶段4-d-6-a）。
    const contextPolicy = deps.runtime.contextPolicy ?? ConfigPolicyDefaults.contextPolicy;
    return new StepRunner({
      model: deps.runtime.model,
      // 阶段 1 / M1：核心旋钮快照随组合根注入，StepRunner 三协作者共享同一份解析结果。
      flags: deps.runtime.flags,
      // M59 能力数据流防火墙：Agent 持有的 assessor（off/未配置为 undefined，零行为变更）。
      // 归 StepRunnerDeps——执行器在审批门之前读它（字段放错对象曾因 spread 绕过 TS 超属性检查）。
      ...(deps.capflowAssessor !== undefined ? { capflow: deps.capflowAssessor } : {}),
      // M106 继承指令信道：委托边显式携带的父代 task（根会话 undefined = 不传，零行为）。
      ...(deps.capflowInheritedTask !== undefined
        ? { capflowInheritedTask: deps.capflowInheritedTask }
        : {}),
      // M60 检索供给：off/未配置为 undefined，零行为变更。
      ...(retrievalContext !== undefined ? { retrievalContext } : {}),
      // U2 repo-map 注入器（4-d-3-c）：组合根工厂按回合构造；关闭/未启用 = undefined。
      ...(repoMap !== undefined ? { repoMap } : {}),
      // M63 降档阶梯（声明式策略；缺省两级全关 = 当前行为快照）。
      contextPolicy,
      tools: deps.runtime.tools,
      approvals: deps.runtime.approvals,
      // R1 挂起协议声明式开关（config 显式值经 ApprovalSuspendPolicy 优先于 env）。
      ...(sections.security.approvalSuspend !== undefined
        ? { approvalSuspend: sections.security.approvalSuspend }
        : {}),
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
      ...(sections.security.calibratedApproval !== undefined
        ? {
            calibration: sections.security.calibratedApproval,
            conformalEvidence: sections.security.calibratedApproval,
            calibrationUnitsJournal: deps.calibrationUnitsJournal,
          }
        : {}),
      fragments: sections.platform.fragments,
      projectInstructionsLoader: deps.runtime.projectInstructionsLoader,
      native: deps.runtime.native,
      // R32 失败自纠：ENOENT 族注入近似路径候选（JS/native 统一增强点）。
      ...(deps.runtime.failureAdvisor !== undefined ? { failureAdvisor: deps.runtime.failureAdvisor } : {}),
      spiller: deps.runtime.spiller,
      // M19-c：过载降级装配——config.fallbackModel 注入 StepRunner（LR-04 消费点首次接通）。
      ...(sections.model.fallbackModel !== undefined
        ? { fallbackModel: sections.model.fallbackModel }
        : {}),
      // M19-e：工具看门狗（缺省 600000，0 = 关闭）。
      toolCallTimeoutMs: sections.tools.toolCallTimeoutMs,
      ...(deps.runtime.attachmentSpiller !== undefined
        ? { attachmentSpiller: deps.runtime.attachmentSpiller }
        : {}),
      discovery: deps.runtime.discovery,
      escalation: deps.runtime.escalation,
      elevatedSandbox: deps.runtime.elevatedSandbox,
      hooks: deps.runtime.hooks,
      live: deps.runtime.live,
      promptInjectionGuard: sections.tools.promptInjectionGuard,
      promptInjectionGuardWeakPolicy: sections.tools.promptInjectionGuardWeakPolicy,
      promptInjectionGuardThresholds: sections.tools.promptInjectionGuardThresholds,
      reasoningEffort,
      // 单次输出上限（env 可选）：给长会话一个成本上界；未设则端点默认。
      maxOutputTokens: AgentLimits.maxOutputTokens(deps.runtime.flags),
      // U2：repo-map 上下文注入。默认开；env ATTESTKERN_REPO_MAP=0 关闭（不增 config schema，避免破 fail-closed 校验）。
      workspaceRoot: sections.workspace.workspaceRoot,
      repoMapEnabled: deps.repoMapEnabled,
      // P2.2 单例收敛：引擎实例由组合根（memoryStackAssembler）构造，经 ResolvedConfig 注入。
      repoMapContext: sections.tools.repoMapContext,
      // U3 混合检索：仅当运行时注入了 embedding（semanticRecall 段或 env 别名构造适配器）才走混合路径。
      embedding: deps.runtime.embedding,
      // P5 自动降档：预算计量桥成的只读端口；非空且置位时 StepContextBuilder 收敛检索预算。
      budgetDegrade: deps.runtime.budgetDegrade,
      // V2：取消信号贯穿模型请求（cancel() → fetch 中断）。
      signal: cancel.toAbortSignal(),
      // 成功回滚必须失效回合 diff（否则 turn_diff / changedCount 仍报告已还原的写入）。
      turnDiff: deps.runtime.turnDiff,
      // 上下文窗口：容量快照的百分比分母（env ATTESTKERN_CONTEXT_WINDOW 优先 → 模型名表 → 缺省）。
      contextWindowTokens: AgentCompactor.resolveContextWindow(deps.runtime),
      // 外置附件根：相对 path 由 ContextAssembler 按 sessions 目录拼绝对路径水合。
      attachmentRoot: deps.runtime.storage.location,
      // P0 AAT：执行前决策记录（库级默认关；AttestKernel.create 缺省开）。
      auditRecords: sections.workspace.auditRecords === true,
      // 阶段3步骤3.2-b：审计链工厂从 runtime 透传（core 只认端口，不 import receipts 实现）。
      auditRecorderFactory: deps.runtime.auditRecorderFactory,
      policySnapshotHash,
      ...(sections.workspace.auditPrincipal !== undefined
        ? { auditPrincipal: sections.workspace.auditPrincipal }
        : {}),
      // P0 CTA：污点隔离模式 + 可选 step-up 端口 + 签名身份。
      ctaMode: sections.security.ctaMode,
      ...(sections.security.ctaStepUp !== undefined
        ? { ctaStepUp: sections.security.ctaStepUp }
        : {}),
      ...(sections.platform.identity !== undefined
        ? { ctaSigner: sections.platform.identity }
        : {}),
      ...(effectJournal !== undefined ? { effectJournal } : {}),
      ...(authorizationLedger !== undefined ? { authorizationLedger } : {}),
      // 阶段4-d-6-b（ADR-007）：污点评估 / CTA 信封构建 / 委托链复核 / 共形快照 id 四端口
      // 由组合根装配，core 只认端口（CTA/委托/共形启用而缺注入时下游 fail-closed）。
      ...(deps.runtime.taintEvaluator !== undefined ? { taintEvaluator: deps.runtime.taintEvaluator } : {}),
      ...(deps.runtime.ctaAttestationBuilder !== undefined ? { ctaAttestationBuilder: deps.runtime.ctaAttestationBuilder } : {}),
      ...(deps.runtime.delegationChain !== undefined ? { delegationChain: deps.runtime.delegationChain } : {}),
      ...(deps.runtime.conformalSnapshotId !== undefined ? { conformalSnapshotId: deps.runtime.conformalSnapshotId } : {}),
    });
  }

  /**
   * 组装回合策略（B4 类内收敛，自 assemble 抽出）：成本信封解析 + TurnPolicy 构造。
   * 纯数据推导，无副作用；抽出后 assemble 只做编排。
   * @param sections 配置七分区视图。
   * @param deps 装配依赖束（读 budgetDegrade）。
   * @returns 生效的回合策略。
   */
  private static buildPolicy(
    sections: ReturnType<typeof ConfigSections.view>,
    deps: AgentStepAssemblerDeps,
  ): TurnPolicy {
    const turnCostEnvelope =
      sections.model.turnCostEnvelopeUsd !== undefined &&
      sections.model.turnCostEnvelopeUsd > 0 &&
      deps.runtime.budgetDegrade !== undefined
        ? new TurnCostEnvelope(
            deps.runtime.budgetDegrade,
            sections.model.turnCostEnvelopeUsd,
          )
        : undefined;
    return TurnPolicy.of({
      maxSteps: sections.tools.maxSteps,
      tokenBudget: AgentLimits.tokenBudget(sections.model.turnTokenBudget, deps.runtime.flags),
      softTokenBudget: AgentLimits.softTokenBudget(sections.model.turnTokenBudget, deps.runtime.flags),
      loopGuard: LoopGuard.fromEnv(deps.runtime.flags),
      ...(turnCostEnvelope !== undefined ? { turnCostEnvelope } : {}),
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
    runtime: AttestRuntime,
    longHorizon: LongHorizonCoordinator,
    sessionId: string,
  ): CompletionGate | undefined {
    const sections = ConfigSections.view(runtime.config);
    const inner = runtime.completionGateFactory?.({
      tools: runtime.tools,
      selfVerify: sections.tools.selfVerify,
      workspaceRoot: sections.workspace.workspaceRoot,
    });
    const lastFailure = runtime.tools.lastFailure?.bind(runtime.tools);
    return longHorizon.checklistFor(sessionId, inner, lastFailure);
  }
}
