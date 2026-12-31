import { ToolResultPipeline } from '../security/toolResultPipeline.ts';
import { selfVerifyCommandDetector } from '../adapters/tool/verify/selfVerifyCommandDetector.ts';
import { TestEvidenceVerdict } from '../adapters/tool/verify/testEvidenceVerdict.ts';
import { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';
import { IsolationGuard } from '../security/install/sandboxes.ts';
import { WorkspaceRevision } from '../adapters/workspace/workspaceRevision.ts';
import { ToolGate } from './toolGate.ts';
import type { CompletionGate } from '../../contracts/ports/runtime/completionGate/completionGate.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import type { RetrievalContextPort } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { RepoMapInjectorPort } from '../../contracts/ports/context/repoMapInjectorPort.ts';
import type { ContextCompactor } from '../context/install/compaction.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { RetrievalSupplyFormat } from '../core/turn/retrievalSupplyFormat.ts';
import { ConfigPolicyDefaults } from '../core/configPolicyDefaults.ts';
import { ToolResultBudgetMeter } from '../core/turn/toolResultBudgetMeter.ts';
import { AgentCompactor } from './agentCompactor.ts';
import { AgentLimits } from '../core/agentLimits.ts';
import type { AgentStepAssemblerDeps } from "../core/agentStepAssembler/agentStepAssemblerDeps.ts";
import { LoopGuard } from '../core/loop/loopGuard.ts';
import { TurnCostEnvelope } from '../core/loop/turnCostEnvelope.ts';
import { SessionScopedState } from '../core/session/sessionScopedState.ts';
import type { SessionRecorder } from '../core/sessionRecorder.ts';
import { StepContextBuilder } from '../context/stepContextBuilder.ts';
import { StepRunner } from './stepRunner.ts';
import { StepToolExecutor } from '../core/stepToolExecutor.ts';
import type { StepBudgetDeps } from '../core/stepTypes/stepBudgetDeps.ts';
import type { StepSessionDeps } from '../core/stepTypes/stepSessionDeps.ts';
import { TurnPolicy } from '../core/turn/turnPolicy.ts';
import { TurnRunner, type TurnCompletionServices, type TurnServices } from '../core/turnRunner.ts';
export type { AgentStepAssemblerDeps } from "../core/agentStepAssembler/agentStepAssemblerDeps.ts";
import type { TurnInput } from "../core/agentStepAssembler/turnInput.ts";

/**
 * 单步/回合装配器（R7 上帝类收口，每个回合重新创建执行器）：
 * `StepRunner` + `TurnRunner` 的**纯装配**——把运行时组合根的端口束按声明式策略
 * 接成回合执行器。装配不含编排（编排仍归 `Agent.continueSession`）、不含收尾
 * （收尾归 `AgentTurnFinalizer`）。
 */
export class AgentStepAssembler {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 装配一个回合执行器。
   * @param deps Agent 侧协作者束（运行时组合根 + 会话级单例）。
   * @param turn 回合输入（记录器 / 取消信号 / 持久化器 / 推理强度 / 审计绑定 / 会话状态）。
   * @returns 装配好的 TurnRunner。
   */
  public static assemble(
    deps: AgentStepAssemblerDeps,
    turn: TurnInput,
  ): TurnRunner {
    const { recorder, persister } = turn;
    const sections = ConfigSections.view(deps.runtime.config);
    const sessionState = turn.sessionState ?? new SessionScopedState();
    const step = AgentStepAssembler.buildStepRunner(deps, sections, { ...turn, sessionState });
    const policy = AgentStepAssembler.buildPolicy(sections, deps);
    const services: TurnServices = {
      persister,
      turnDiff: deps.runtime.turnDiff,
      autoCheckpoints: deps.autoCheckpoints,
      longTerm: deps.runtime.longTermMemory,
      extractor: deps.runtime.memoryExtractor,
      workflowMemory: deps.runtime.workflowMemory,
    };
    const revision = new WorkspaceRevision(sections.tools.selfVerify?.timeoutMs ?? SelfVerifyPolicy.DEFAULT_TIMEOUT_MS);
    const observeRevision = (signal?: AbortSignal, postimages?: ReadonlyMap<string, string>): Promise<string | undefined> =>
      revision.observe(sections.workspace.workspaceRoot, signal, postimages);
    const completionGate = AgentStepAssembler.buildCompletionGate(deps, sections, { sessionId: recorder.sessionId(), observeRevision, turnId: () => recorder.verificationTurnId });
    const reviewer = deps.runtime.reviewer;
    const completion: TurnCompletionServices = {
      gate: completionGate,
      reviewer: reviewer && { review: request => reviewer.review(request), observeRevision },
      reviewBlock: deps.reviewBlock,
      todo: sections.tools.todo,
      failureLedger: sessionState.failureLedger,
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
      budgetDegrade: deps.runtime.budgetDegrade,
      // M40/工具面同款口径：弱证据阈值覆盖透传（review-r5 P2-4），供给面不另设基线。
      thresholds: sections.tools.promptInjectionGuardThresholds,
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
      embedding: deps.runtime.embedding,
      budgetDegrade: deps.runtime.budgetDegrade,
    });
  }

  /** 模型和工具复用会话登记时取得的信号，模型与投影共享本回合预算。 */
  private static buildStepRunner(
    deps: AgentStepAssemblerDeps,
    sections: ReturnType<typeof ConfigSections.view>,
    turn: TurnInput & { readonly sessionState: SessionScopedState },
  ): StepRunner {
    const { runtime } = deps;
    const { recorder } = turn;
    const session: StepSessionDeps = {
      recorder,
      sessionId: recorder.sessionId(),
      sessionState: turn.sessionState,
    };
    const compactor = AgentCompactor.build(runtime, deps.calibration);
    const budget = {
      compactor,
      budgetMeter: new ToolResultBudgetMeter(),
      contextWindowTokens: AgentCompactor.resolveContextWindow(runtime),
      fragments: sections.platform.fragments,
    } satisfies StepBudgetDeps;
    const { signal } = turn;
    const context = new StepContextBuilder({
      ...session,
      ...budget,
      tools: runtime.tools,
      flags: runtime.flags,
      discovery: runtime.discovery,
      workspaceRoot: sections.workspace.workspaceRoot,
      attachmentRoot: runtime.storage.location,
      budgetDegrade: runtime.budgetDegrade,
      projectInstructionsLoader: runtime.projectInstructionsLoader,
      projectInstructionsEnabled: undefined,
      retrievalContext: AgentStepAssembler.buildRetrievalContext(deps, sections, compactor, recorder),
      repoMap: AgentStepAssembler.buildRepoMapInjector(deps, sections),
      contextPolicy: runtime.contextPolicy ?? ConfigPolicyDefaults.contextPolicy,
    });
    const executor = AgentStepAssembler.buildTools(deps, sections, {
      recorder, signal, budgetMeter: budget.budgetMeter,
      policySnapshotHash: turn.policySnapshotHash,
      effectJournal: turn.effectJournal,
      authorizationLedger: turn.authorizationLedger,
    });
    return new StepRunner({
      ...session,
      ...budget,
      signal,
      model: runtime.model,
      fallbackModel: sections.model.fallbackModel,
      reasoningEffort: turn.reasoningEffort,
      maxOutputTokens: AgentLimits.maxOutputTokens(runtime.flags),
      maxOutputRecoveries: undefined,
      live: runtime.live,
      calibrator: deps.calibration,
      sandbox: runtime.sandbox,
    }, context, executor);
  }

  private static buildTools(
    deps: AgentStepAssemblerDeps,
    sections: ReturnType<typeof ConfigSections.view>,
    turn: Pick<TurnInput, 'recorder' | 'signal' | 'policySnapshotHash' | 'effectJournal' | 'authorizationLedger'> & {
      readonly budgetMeter: ToolResultBudgetMeter;
    },
  ): StepToolExecutor {
    const { runtime } = deps;
    const { security, tools, workspace } = sections;
    const calibration = security.calibratedApproval;
    return new StepToolExecutor({
      tools: runtime.tools,
      turnDiff: runtime.turnDiff,
      toolCallTimeoutMs: tools.toolCallTimeoutMs,
      toolResourceGate: runtime.toolResourceGate,
      flags: runtime.flags,
      native: runtime.native,
      failureAdvisor: runtime.failureAdvisor,
      calibration,
      delegationChain: runtime.delegationChain,
      access: {
        approvals: runtime.approvals,
        approvalSuspend: security.approvalSuspend,
        gate: runtime.gate ?? new ToolGate({
          approvals: runtime.approvals,
          sandbox: runtime.sandbox,
          escalation: runtime.escalation,
          elevatedSandbox: runtime.elevatedSandbox,
        }),
        capflowInheritedTask: deps.capflowInheritedTask,
        recorder: turn.recorder,
        signal: turn.signal,
      },
    }, {
      sandbox: runtime.sandbox,
      escalation: runtime.escalation,
      elevatedSandbox: runtime.elevatedSandbox,
      capflow: deps.capflowAssessor,
      effectJournal: turn.effectJournal,
      authorizationLedger: turn.authorizationLedger,
      accounting: {
        recorder: turn.recorder,
        auditRecords: workspace.auditRecords === true,
        auditPrincipal: workspace.auditPrincipal,
        auditRecorderFactory: runtime.auditRecorderFactory,
        policySnapshotHash: turn.policySnapshotHash,
        conformalEvidence: calibration,
        calibrationUnitsJournal: calibration === undefined ? undefined : deps.calibrationUnitsJournal,
        conformalSnapshotId: runtime.conformalSnapshotId,
      },
      cta: {
        mode: security.ctaMode ?? 'off',
        stepUp: security.ctaStepUp,
        signer: sections.platform.identity,
        taintEvaluator: runtime.taintEvaluator,
        attestationBuilder: runtime.ctaAttestationBuilder,
      },
    }, {
      pipeline: new ToolResultPipeline({
        supervisor: runtime.supervisor,
        budgetMeter: turn.budgetMeter,
        spiller: runtime.spiller,
        attachmentSpiller: runtime.attachmentSpiller,
        promptInjectionGuard: tools.promptInjectionGuard,
        promptInjectionGuardWeakPolicy: tools.promptInjectionGuardWeakPolicy,
        promptInjectionGuardThresholds: tools.promptInjectionGuardThresholds,
      }),
      recording: {
        hooks: runtime.hooks,
        supervisor: runtime.supervisor,
        repoMapContext: tools.repoMapContext,
        workspaceRoot: workspace.workspaceRoot,
        turnDiff: runtime.turnDiff,
      },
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
      turnCostEnvelope,
    });
  }

  /**
   * 组装完成闸门：组合根工厂产的既有闸门 + 长时程收尾检查清单（按会话决定是否包）。
   * @param deps 运行时与长时程协调器。
   * @param sections 本回合配置视图。
   * @param scope 会话与当前工作区观察器。
   * @returns 生效闸门；两者皆无时为 undefined。
   */
  private static buildCompletionGate(
    { runtime, longHorizon }: Pick<AgentStepAssemblerDeps, 'runtime' | 'longHorizon'>,
    sections: ReturnType<typeof ConfigSections.view>,
    scope: { readonly sessionId: string; readonly turnId: () => string; readonly observeRevision: CompletionGate['observeRevision'] },
  ): CompletionGate | undefined {
    const inner = runtime.completionGateFactory?.({
      tools: runtime.tools,
      selfVerify: sections.tools.selfVerify,
      workspaceRoot: sections.workspace.workspaceRoot,
      observeRevision: scope.observeRevision,
    });
    const lastFailure = runtime.tools.lastFailure?.bind(runtime.tools);
    const gate = longHorizon.checklistFor(scope.sessionId, inner, lastFailure);
    if (!gate) return undefined;
    const checklist = longHorizon.checklistCommand?.(scope.sessionId);
    const commandFor = (commandId?: string) => checklist && TestEvidenceVerdict.commandId(checklist) === commandId
      ? checklist : sections.tools.selfVerify?.command;
    const policy = runtime.sandbox instanceof IsolationGuard ? runtime.sandbox.inspect().policyVersion : undefined;
    return {
      kind: gate.kind,
      observeRevision: gate.observeRevision?.bind(gate),
      verify: gate.verify.bind(gate),
      ...(gate.priorIssue && { priorIssue: gate.priorIssue.bind(gate) }),
      ...(gate.assess && { assess: async (sessionId: string, signal?: AbortSignal) => {
        const paths = runtime.turnDiff?.postimageDigests?.(sessionId);
        const plan = paths?.size ? selfVerifyCommandDetector.boundPlan(
          sections.workspace.workspaceRoot, [...paths.keys()], sections.tools.selfVerify?.command,
        ) : undefined;
        const checklistPlan = plan && paths && checklist && checklist !== sections.tools.selfVerify?.command
          ? selfVerifyCommandDetector.boundPlan(sections.workspace.workspaceRoot, [...paths.keys()], checklist) : plan;
        const result = await gate.assess!(sessionId, signal, {
          id: scope.turnId(),
          ...(plan && { bind: summary => TestEvidenceVerdict.bind(summary, plan) }),
        });
        const selected = commandFor(result.verification.commandId) === checklist ? checklistPlan : plan;
        if (!selected) return result;
        return { ...result, verification: TestEvidenceVerdict.bind(result.verification, selected) };
      } }),
      bindVerification: (summary, paths) => {
        const result = policy ? { ...summary, isolationPolicyVersion: policy } : summary;
        if (!paths) return result.state === 'passed'
          ? { ...result, state: 'inconclusive', reason: 'unobserved-input' } : result;
        if (!paths.length) return result;
        if (result.state === 'passed' && !result.planId) {
          return { ...result, state: 'inconclusive', reason: 'missing-dispatch-plan' };
        }
        return TestEvidenceVerdict.bind(result, selfVerifyCommandDetector.boundPlan(
          sections.workspace.workspaceRoot, paths, commandFor(result.commandId),
        ));
      },
    };
  }
}
