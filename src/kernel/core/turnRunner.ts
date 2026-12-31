import { ModelCallError } from '../../contracts/errors/modelCallError.ts';
import { TokenBudgetExceededError } from './turn/tokenBudgetExceededError.ts';
import type { ContextCacheReadout } from '../../contracts/ports/composition/contextCacheReadout.ts';
import type { ToolResultBudgetReadout } from '../../contracts/ports/composition/toolResultBudgetReadout.ts';
import type { LongTermMemoryPort } from '../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryExtractorPort } from '../../contracts/ports/memory/memoryExtractor/memoryExtractorPort.ts';
import { BudgetExceededError } from '../../contracts/ports/model/model.ts';
import type { CheckpointManagerPort } from '../../contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { TurnDiffTrackerPort } from '../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { PendingRequest } from '../../contracts/ports/runtime/agent/pendingRequest.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { HarnessTexts } from './harnessTexts/harnessTexts.ts';
import { ApprovalSuspendedError } from '../../contracts/errors/approvalSuspendedError.ts';
import { EvidenceLedger } from './evidenceLedger.ts';
import type { EventPersister } from './loop/eventPersister.ts';
import { LoopGuard, type LoopDecision } from './loop/loopGuard.ts';
import { StepCancellation } from '../../foundation/stepCancellation.ts';
import { TurnCompletionJudge } from './loop/turnCompletionJudge.ts';
import { TurnCostEnvelope } from './loop/turnCostEnvelope.ts';
import type { SessionRecorder } from './sessionRecorder.ts';
import type { SteeringItem } from './steering/steeringQueue.ts';
import type { StepOutcome, StepRunner } from './stepRunner.ts';
import type { TurnOutcome } from "./turnRunner/turnOutcome.ts";
import { TurnStopReason } from "./turnRunner/turnOutcome.ts";
import { TurnCloser } from "./turnRunner/turnCloser.ts";
import { WorkflowCompletion } from '../../foundation/workflowCompletion.ts';
import { WorkflowMemoryRecorder } from './workflowMemoryRecorder.ts';

// 完成闸门契约已下沉到 `ports/runtime/completionGate.ts`（2026-09-27，修架构违规：契约留在 core
// 会逼适配器 import core）。此处原路径**继续导出**，保持既有公共 API 面不变。
export type { CompletionGate } from '../../contracts/ports/runtime/completionGate/completionGate.ts';
export type { TurnCompletionServices } from "./turnRunner/turnCompletionServices.ts";
export type { TurnOutcome } from "./turnRunner/turnOutcome.ts";
export { TurnStopReason } from "./turnRunner/turnOutcome.ts";
export type { TurnRunnerOptions } from "./turnRunner/turnRunnerOptions.ts";
export type { TurnServices } from "./turnRunner/turnServices.ts";

import type { TurnExit } from './turnRunner/turnExit.ts';
import { TurnProgress } from './turnRunner/turnProgress.ts';
import { TurnBudgetNotices } from "./turnRunner/turnBudgetNotices.ts";
import type { TurnRunnerOptions } from "./turnRunner/turnRunnerOptions.ts";
import { TurnReadoutCapture } from "./turnRunner/turnReadoutCapture.ts";

/** 回合执行器：0..n 步，直到模型输出文本（任务完成）；`maxSteps > 0` 时才额外受步数上限约束。 */
export class TurnRunner {
  /** 单步执行器。 */
  private readonly stepRunner: StepRunner;
  /** 会话记录器。 */
  private readonly recorder: SessionRecorder;
  /** 本回合逐步读数捕获器（M88 逐步入账；捕获/闸门/快照收在 {@link TurnReadoutCapture}）。 */
  private readonly readoutCapture: TurnReadoutCapture;

  /**
   * 本回合逐步捕获的缓存读数（M88 逐步入账）。
   *
   * 旧口径（M64）只记**回合最后一步**——20 步回合的前 19 个请求（长会话命中率主体）
   * 完全不入 Σ；失败回合（异常上抛）整体不入账。现在每步完成即捕获，`Agent` 在收尾
   * （含失败路径）统一冲账进内核级台账。
   */
  public get readoutsOfTurn(): readonly ContextCacheReadout[] {
    return this.readoutCapture.all;
  }

  /**
   * 本回合工具结果预算读数（M94）：`StepRunner.budgetReadoutOfTurn` 的透传（计量器随
   * StepRunner 逐回合新建，spill/trim/snip 在回合执行途中累入）。`Agent` 收尾冲账一次
   * （成功与失败路径都要）——单消费者，不要读两次。
   */
  public get budgetReadoutOfTurn(): ToolResultBudgetReadout | undefined {
    return this.stepRunner.budgetReadoutOfTurn;
  }

  /** 本回合已上报的 token：只读 `StepRunner` 的账本（主请求 / 续写 / 兜底 / 辅助 / 失败调用同源入账，不另加逐步累加；usage 缺失的调用不计，绝不臆造）。 */
  private get spentTokens(): number { return this.stepRunner.measuredTokensOfTurn ?? 0; }
  private stoppedSteps = 0;

  /** 异常出口与正常结果共用已计量的用量，不从旧事件推算本轮进度。 */
  public get interruptedProgress(): { readonly steps: number; readonly usageTokens: number } {
    return { steps: this.stoppedSteps, usageTokens: this.spentTokens };
  }

  /** 步数上限。 */
  private readonly maxSteps: number;
  /** 回合级变更追踪器（可选）。 */
  private readonly turnDiff: TurnDiffTrackerPort | undefined;
  /** 长期记忆端口（可选）。 */
  private readonly longTerm: LongTermMemoryPort | undefined;
  /** 长期记忆蒸馏器（可选）。 */
  private readonly extractor: MemoryExtractorPort | undefined;
  /** 失控检测器（可选）。 */
  private readonly loopGuard: LoopGuard | undefined;
  /** 增量持久化器（可选）。 */
  private readonly persister: EventPersister | undefined;
  /** 回合收尾组装（P3 棘轮拆出：flush/diff/固化/outcome 映射收在 TurnCloser）。 */
  private readonly closer: TurnCloser;
  /** 回合 token 预算（0 = 关闭）。 */
  private readonly tokenBudget: number;
  /** 回合成本信封（M57，可选；undefined = 关闭）。 */
  private readonly turnCostEnvelope: TurnCostEnvelope | undefined;
  /** 自动检查点（可选）。 */
  private readonly autoCheckpoints: CheckpointManagerPort | undefined;
  /** 完成判定器（证据下限 / 闸门 / reviewer / 待办）。 */
  private readonly completionJudge: TurnCompletionJudge;
  private readonly gate: NonNullable<TurnRunnerOptions['completion']>['gate'];
  /** 软 token 预算（0 = 关闭）。 */
  private readonly softTokenBudget: number;
  /** steering 取件器（可选）。 */
  private readonly steering: (() => SteeringItem | undefined) | undefined;
  /** Workflow Memory 自动沉淀/召回器（未注入为 undefined）。 */
  private readonly workflowRecorder: WorkflowMemoryRecorder | undefined;

  /**
   * @param options 回合执行器装配项（协作者、预算、闸门、持久化与记忆端口）。
   */
  public constructor(options: TurnRunnerOptions) {
    const services = options.services ?? {};
    const completion = options.completion ?? {};
    const reviewer = completion.reviewer;
    this.stepRunner = options.stepRunner;
    this.recorder = options.recorder;
    this.readoutCapture = new TurnReadoutCapture(options.stepRunner);
    this.maxSteps = options.policy.maxSteps;
    this.tokenBudget = options.policy.tokenBudget;
    this.softTokenBudget = options.policy.softTokenBudget;
    this.stepRunner.configureBudget?.(this.tokenBudget, this.softTokenBudget);
    this.turnCostEnvelope = options.policy.turnCostEnvelope;
    this.loopGuard = options.policy.loopGuard;
    this.turnDiff = services.turnDiff;
    this.gate = completion.gate;
    this.longTerm = services.longTerm;
    this.extractor = services.extractor;
    this.persister = services.persister;
    this.closer = new TurnCloser({
      emitTurnDiff: (sessionId) => this.emitTurnDiff(sessionId),
      consolidateMemory: () => this.consolidateMemory(),
    }, this.recorder.diagnostics);
    this.autoCheckpoints = services.autoCheckpoints;
    this.steering = options.steering;
    this.completionJudge = new TurnCompletionJudge({
      recorder: options.recorder,
      completionGate: completion.gate,
      turnDiff: services.turnDiff,
      reviewer: reviewer === undefined ? undefined : {
        ...(reviewer.observeRevision && { observeRevision: reviewer.observeRevision.bind(reviewer) }),
        review: (request) => reviewer.review({ ...request,
          invokeModel: (model, input) => this.stepRunner.invokeAuxiliaryModel(model, input),
        }),
      },
      reviewBlock: completion.reviewBlock,
      todo: completion.todo,
      failureLedger: completion.failureLedger,
    });
    this.workflowRecorder =
      services.workflowMemory === undefined
        ? undefined
        : new WorkflowMemoryRecorder(services.workflowMemory);
  }

  /** 运行一个回合。 */
  public async run(context: ToolContext): Promise<TurnOutcome> {
    this.recorder.diagnostics?.debug('turn.start', { maxSteps: this.maxSteps });
    // 2026-11-11 审计 P1：取消可能发生在** hydrate/构造阶段**（resume 在 `await storage.load`
    // 时按 Stop、或进程 shutdown），此时令牌在回合开始前就已取消。旧实现只在模型/工具适配器
    // 内部看 signal，而本地模型/mock 未必看 ⇒ 取消被静默吞掉、回合照常产出「完成」结果。
    // 回合起点先验一次，把取消变成结构化 `CancelledError`（Agent 侧据此跳过「回合失败」留痕）。
    StepCancellation.throwIfCancelled(context.signal);
    // 2026-11-08 审计 P1（失败回合的基线泄漏）：`turnDiff` 经 `runtime.turnDiff` **跨回合共享**，
    // 而旧实现只在 `closeTurn`（：573）里重置——回合抛异常时那条路径根本不会执行。于是失败
    // 回合留下的 baseline/current 会带进下一回合：下一回合哪怕**一个文件都没写**，回合末也会
    // 产出一份属于上一回合的 `turn_diff`，`TurnCompletionJudge` 还会据此误判「本回合改过文件」
    // 而平白跑一次 turn-end 验证。重置移到回合**起点**：每回合的 diff 只描述本回合的写入；
    // `closeTurn` 里的重置保留（收尾即释放共享实例，与事件语义一致）。
    this.turnDiff?.reset(context.sessionId);
    // M57 回合成本信封：回合起点建立基线（**必须**在此调用——旧实现 begin() 零调用点，
    // 基线永不建立 ⇒ exceeded() 恒 false，整个信封是死代码；二轮自查 P0）。
    this.turnCostEnvelope?.begin();
    // M88 逐步入账：本回合读数从零捕获（TurnRunner 实例虽每回合新建，这里仍是防御性复位）。
    this.readoutCapture.reset();
    const workflow = await this.prepareWorkflow();
    // 标记回合起点：finalText 只认本回合产出的 assistant，避免 resume 时串到历史答案（#OBS-10）。
    this.recorder.markTurnStart();
    const progress = new TurnProgress();
    try {
      return await this.completeTurn({ ...context, verificationTurnId: this.recorder.verificationTurnId }, progress, workflow);
    } catch (error) {
      this.stoppedSteps = progress.steps;
      this.recorder.turnVerification({
        schemaVersion: 1, phase: 'exception', verificationState: 'unverified',
        changes: this.turnDiff?.changes?.(context.sessionId) ?? null,
        review: null, verification: progress.claim.verification ?? null,
        isolationPolicyVersion: progress.claim.verification?.isolationPolicyVersion ?? null,
      });
      throw error;
    }
  }

  private async completeTurn(
    context: ToolContext, progress: TurnProgress, workflow: Awaited<ReturnType<TurnRunner['prepareWorkflow']>>,
  ): Promise<TurnOutcome> {
    let exit: TurnExit;
    try {
      exit = await this.runSteps(context, progress);
    } finally {
      // 失败、取消和挂起也可能已有计费请求。按请求序号去重。
      this.readoutCapture.capture();
    }
    this.completionJudge.review.freeze(progress.claim, context.sessionId);
    const changes = this.turnDiff?.changes?.(context.sessionId);
    const writes = this.turnDiff?.postimageDigests?.(context.sessionId);
    const valid = this.turnDiff?.isValid?.(context.sessionId);
    const paths = valid === false ? undefined : writes?.size ? [...writes.keys()]
      : valid === true && this.turnDiff?.changedCount(context.sessionId) === 0 ? [] : undefined;
    const outcome = exit.reason === TurnStopReason.approvalSuspended
      ? await this.closeSuspended(context.sessionId, progress, exit.pendingRequests)
      : await this.finalizeTurn(context.sessionId, progress, exit.reason);
    await this.completionJudge.review.confirm(progress.claim, context.signal);
    const evidence = await this.completionJudge.finalEvidence(progress.claim, context.signal);
    const verification = evidence && this.gate?.bindVerification
      ? this.gate.bindVerification(evidence, paths) : evidence;
    if (progress.claim.verificationState !== 'failed' && (verification?.state === 'stale'
      || (evidence?.state === 'passed' && verification?.state !== 'passed'))) {
      progress.claim.verificationState = 'unverified';
    }
    const result = {
      ...outcome, verificationState: progress.claim.verificationState,
      ...(progress.claim.review === undefined ? {} : { review: progress.claim.review }),
      ...(verification === undefined ? {} : { verification }),
    };
    await this.captureWorkflow(workflow.task, workflow.start, result);
    const turnEvents = this.recorder.eventsSinceTurnStart();
    if (verification || (exit.reason === TurnStopReason.converged && turnEvents.length > 0) || exit.reason === TurnStopReason.approvalSuspended ||
        changes?.length || valid === false || progress.claim.review?.patchId || progress.claim.review?.required) {
      this.recorder.turnVerification({
        schemaVersion: 1, verification: verification ?? null, review: progress.claim.review ?? null,
        phase: exit.reason === TurnStopReason.approvalSuspended ? 'interrupted' : 'returned',
        stopReason: exit.reason,
        changes: changes ?? (valid === false || turnEvents.some(event => event.type === 'tool_call') ? null : []),
        isolationPolicyVersion: verification?.isolationPolicyVersion ?? null,
        verificationState: progress.claim.verificationState,
      });
    }
    return result;
  }

  private async runSteps(context: ToolContext, progress: TurnProgress): Promise<TurnExit> {
    while (!(this.maxSteps > 0) || progress.steps < this.maxSteps) {
      const stepped = await this.stepOnce(context, progress);
      this.readoutCapture.capture();
      if (typeof stepped !== 'string') return stepped;

      progress.recordStep(stepped);
      await this.maybeAutoCheckpoint(progress.steps, context.sessionId);
      this.persister?.schedule();
      const stop = this.checkBudget(progress, 'step');
      if (stop !== undefined) return stop;

      if (stepped === 'tool' && this.observeLoopGuard(progress.nudgedViolations)) return { reason: TurnStopReason.loopGuard };
      if (stepped === 'empty' && this.emptyStallReached(progress.consecutiveEmpty, progress.steps)) {
        return { reason: TurnStopReason.emptyStall };
      }
      const steered = !context.signal?.aborted && (this.maxSteps <= 0 || progress.steps < this.maxSteps) && await this.consumeSteering();
      if (stepped === 'text') {
        // 插话已经入事件流，需要下一步响应，不能用上一条文本判定完成。
        if (steered) continue;
        const action = await this.completionJudge.judge(
          progress.claim, context.sessionId, progress.steps, progress.todoReminded, context.signal,
        );
        const reviewStop = this.checkBudget(progress, 'completion');
        if (reviewStop !== undefined) return reviewStop;
        if (action === 'done') return { reason: TurnStopReason.converged };
        progress.todoReminded ||= action === 'nudge';
      }
    }
    return { reason: TurnStopReason.maxSteps };
  }

  /** 正常停止或截断后总结、补检引用并收尾。 */
  private async finalizeTurn(
    sessionId: string,
    { claim, steps }: TurnProgress,
    stopReason: Exclude<TurnExit['reason'], typeof TurnStopReason.approvalSuspended>,
  ): Promise<TurnOutcome> {
    const converged = stopReason === TurnStopReason.converged;
    // 中断后生成交接；自然收敛时复用结论，不增加模型调用。
    let finalText: string | undefined;
    try {
      finalText = await this.finalTextOf(stopReason);
    } finally {
      // M92 二轮 P2-1：finalize 兜底请求（含两段式回退）的读数经闸门补捕获——
      // finalize 完成后已写 lastContext/lastUsage/gap（completedRequests 推进）；
      // finalize 异常（取消上抛）时已完成段同样入账。
      this.readoutCapture.capture();
    }
    // R10/A2（review P1）：兜底总结（步数耗尽 / 空转 / 失控）不经过
    // `CompletionJudge.handleClaim`，引用检查要在这里补一次：有文件写类成功 + 文本零引用
    // ⇒ unverified。只从 `not-run` 升级，不覆盖既有的 failed/gated 结论。
    if (finalText !== undefined && finalText.trim() !== '' && claim.verificationState === 'not-run') {
      const verdict = EvidenceLedger.citationVerdictOf(
        this.recorder.eventsSinceTurnStart(),
        finalText,
        { workspaceChanged: (this.turnDiff?.changedCount(sessionId) ?? 0) > 0 },
      );
      if (!verdict.ok) {
        claim.verificationState = 'unverified';
        this.recorder.diagnostics?.warn('turn.citation.missing', { reason: verdict.reason ?? 'no-citation' });
      }
    }
    return this.closer.close({
      sessionId,
      steps,
      usageTokens: this.spentTokens,
      aborted: stopReason === TurnStopReason.loopGuard,
      // 未自然收敛（预算/失控/空转/步数上限任一）都要如实上报"没做完"。
      truncated: !converged,
      finalText,
      verificationState: claim.verificationState,
      // P3 可观测性：结构化停止原因（评测回执归因 agent-stopped 不再解析文本）。
      stopReason,
    });
  }

  /** 预算耗尽和审批挂起都直接停止，只有真正完成的步骤才进入步后记账。 */
  private async stepOnce(context: ToolContext, progress: TurnProgress): Promise<StepOutcome | TurnExit> {
    for (;;) {
      // 每次重新派发前都检查，取消可能发生在流重置或重试通知期间。
      StepCancellation.throwIfCancelled(context.signal);
      try {
        return await this.stepRunner.run(context);
      } catch (err) {
        if (err instanceof BudgetExceededError || err instanceof TokenBudgetExceededError) {
          this.recorder.diagnostics?.warn('turn.budget_exceeded', { steps: progress.steps, usageTokens: this.spentTokens });
          this.recorder.system(HarnessTexts.runtime('budgetExceededNotice'));
          return { reason: err instanceof BudgetExceededError ? TurnStopReason.usdBudget : TurnStopReason.tokenBudget };
        }
        if (err instanceof ApprovalSuspendedError) {
          return { reason: TurnStopReason.approvalSuspended, pendingRequests: err.pendingRequests };
        }
        if (!(err instanceof ModelCallError) || !err.retryable || err.attemptsExhausted) throw err;
        const attempt = progress.reserveRetry();
        if (attempt === undefined) throw err;
        this.stepRunner.resetStream?.(attempt + 1);
        this.recorder.diagnostics?.warn('turn.step_retry', { steps: progress.steps, attempt, status: err.status });
        this.recorder.system(HarnessTexts.runtime('stepRetryNotice', {
          message: err.message,
          attempt: String(attempt),
          max: String(TurnProgress.MAX_STEP_RETRIES),
        }));
      }
    }
  }

  private checkBudget(progress: TurnProgress, stage: 'step' | 'completion'): TurnExit | undefined {
    const tokens = this.applyTokenBudgets(this.spentTokens, progress.softBudgetNudged);
    progress.softBudgetNudged = tokens.softNudged;
    // 步后两种超额都通知，token 优先归因。完成闸门后沿用硬限短路语义。
    const costExceeded = (stage === 'step' || !tokens.stop) && this.applyCostEnvelope();
    if (tokens.stop) return { reason: TurnStopReason.tokenBudget };
    return costExceeded ? { reason: TurnStopReason.costEnvelope } : undefined;
  }

  /**
   * 回合成本信封检查（M57）：差分超限 ⇒ 记录 `turn.envelope_exceeded` 事件并停步。
   * 幂等：信封内部 stopped 标记保证同一回合只记一次。
   * @returns 应停止为 true。
   */
  private applyCostEnvelope(): boolean {
    const envelope = this.turnCostEnvelope;
    if (envelope === undefined || !envelope.exceeded()) {
      return false;
    }
    envelope.markStopped();
    this.recorder.diagnostics?.warn('turn.envelope_exceeded', { envelopeUsd: envelope.limit });
    this.recorder.system(
      HarnessTexts.runtime('turnEnvelopeExceeded', { envelope: String(envelope.limit) }),
    );
    return true;
  }

  /**
   * 连续空响应是否已到止损线（run 的循环体抽出）：到线记 warn 并退出循环。
   * @param consecutiveEmpty 当前连续空步数。
   * @param steps 当前步号。
   * @returns 达到止损线为 true。
   */
  private emptyStallReached(consecutiveEmpty: number, steps: number): boolean {
    this.recorder.diagnostics?.warn('turn.empty_step', {
      step: steps,
      consecutiveEmpty,
      maxConsecutiveEmpty: TurnProgress.MAX_CONSECUTIVE_EMPTY,
    });
    return consecutiveEmpty >= TurnProgress.MAX_CONSECUTIVE_EMPTY;
  }

  /**
   * 步边界消费一条 steering（A8）。
   *
   * 文本与附件一起作为**一条** user 消息记录，保证模型下一轮看到的补充内容与
   * 「用户正常发送」同构（2026-10-31：插话模式支持图片 / 视频 / GIF / 文件）。
   * @returns 是否注入了一条 user 消息（true ⇒ 下一步继续）。
   */
  private async consumeSteering(): Promise<boolean> {
    const item = this.steering?.();
    if (item === undefined) return false;
    if (!item.receipt) {
      this.recorder.user(item.text, item.images, item.files);
      return true;
    }
    try {
      const event = this.recorder.user(item.text, item.images, item.files, item.receipt);
      await this.persister?.flush();
      const history = this.recorder.allEvents();
      const persisted = this.persister && !this.persister.hasUnsaved(history) && history.at(-1)?.id === event.id;
      item.receipt.recorded(persisted ? event : undefined);
    } catch (error) {
      item.receipt.recorded();
      throw error;
    }
    return true;
  }

  /**
   * 回合开始：按任务召回 workflow 并记事件起点（P4）；未注入即零行为。
   * @returns 任务文本与事件起点
   */
  private async prepareWorkflow(): Promise<{ task?: string; start: number }> {
    const task = WorkflowMemoryRecorder.taskOf(this.recorder.allEvents());
    const priming = await this.workflowRecorder?.prime(task);
    if (priming !== undefined) {
      this.recorder.system(priming);
    }
    return { ...(task === undefined ? {} : { task }), start: this.recorder.allEvents().length };
  }

  /** 回合模板和工作流执行采用相同的完成判据。 */
  public static isWorkflowSuccess(
    outcome: Pick<TurnOutcome, 'truncated' | 'aborted' | 'verificationState' | 'interrupted'>,
  ): boolean {
    return !WorkflowCompletion.isIncomplete(outcome);
  }

  /**
   * 成功回合自动沉淀 workflow（P4）；失败/截断/未验证/核验失败即不记，写失败 fail-open。
   *
   * 2026-11-07 审计 P0：旧判据只排除 `unverified`，把 `failed`（含 VRR-Stop 止损）
   * 也当成成功模板 prime 进后续回合。核验失败 = 未取得通过结论，绝不能沉淀为成功经验。
   *
   * @param task 本回合任务
   * @param start 本回合事件起点
   * @param outcome 回合结果
   * @returns 无返回值
   */
  private async captureWorkflow(
    task: string | undefined,
    start: number,
    outcome: TurnOutcome,
  ): Promise<void> {
    const success = TurnRunner.isWorkflowSuccess(outcome);
    await this.workflowRecorder?.capture(task, this.recorder.allEvents().slice(start), success);
  }

  /**
   * 应用软/硬 token 预算：软预算只写一次收尾提醒，硬预算返回 `stop=true`。
   * @param usageTokens 本回合累计 token。
   * @param softNudged 软预算是否已提醒过。
   * @returns 是否停止步进 + 更新后的软提醒标记。
   */
  private applyTokenBudgets(
    usageTokens: number,
    softNudged: boolean,
  ): { readonly stop: boolean; readonly softNudged: boolean } {
    let nudged = softNudged;
    if (this.softTokenBudget > 0 && !nudged && (usageTokens >= this.softTokenBudget || this.stepRunner.nearSoftTokenBudget)) {
      nudged = true;
      TurnBudgetNotices.softNudge(this.recorder, () => this.stepRunner.enterBudgetWrapUp?.(), usageTokens, this.softTokenBudget);
    }
    if (this.tokenBudget > 0 && usageTokens >= this.tokenBudget) {
      TurnBudgetNotices.hardStop(this.recorder, usageTokens, this.tokenBudget);
      return { stop: true, softNudged: nudged };
    }
    return { stop: false, softNudged: nudged };
  }

  /**
   * 取本回合的最终文本（从 `run` 外移：铁律函数体上限，且这段是自洽的一件事）。
   *
   * 自然收敛时复用结论；中断时生成交接，避免把工具执行前的计划当成最终答复。
   * @param reason 停止原因。费用已触顶时只生成本地交接，不再调用模型。
   * @returns 结论或交接；中断且无法生成交接时明确说明未完成。
   */
  private async finalTextOf(reason: TurnExit['reason']): Promise<string | undefined> {
    const converged = reason === TurnStopReason.converged;
    const costStopped = reason === TurnStopReason.usdBudget || reason === TurnStopReason.costEnvelope;
    const existing = this.recorder.lastAssistantText();
    const fallback = converged ? undefined : HarnessTexts.runtime('incompleteTurnHandoff');
    if (converged && existing !== undefined && existing.trim() !== '') return existing;
    const summary = !costStopped && typeof this.stepRunner.finalize === 'function' ? await this.stepRunner.finalize() : undefined;
    if (summary !== undefined && summary.trim() !== '') return summary;
    if (fallback !== undefined) this.recorder.assistant(fallback);
    return fallback;
  }
  /**
   * 每 20 步自动落一次事件检查点（LR-06）。失败只告警——检查点是增强，不是主流程闸门。
   *
   * 2026-11-08 审计 P2（键无限膨胀）：标签原为 `auto-${steps}`，每个节点都写一份**完整的
   * 事件日志副本**到新 storage key（`checkpoint:<sid>:auto-20/40/60…`），StoragePort 没有
   * delete 通道 ⇒ 长回合每 20 步永久多一份全量副本，60 步就是 3 份、600 步就是 30 份。
   * 自动检查点只需要「最近一次自动快照」，故改用**滚动键** `auto`（同 label 覆盖旧快照，
   * 索引里也只保留一项）；每回合最多 1 个 auto 键。用户显式打的检查点标签不受影响。
   * @param steps 当前步数。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  private async maybeAutoCheckpoint(steps: number, sessionId: string): Promise<void> {
    if (this.autoCheckpoints === undefined || steps % 20 !== 0) return;
    try {
      await this.autoCheckpoints.snapshot(sessionId, 'auto');
    } catch (error) {
      this.recorder.diagnostics?.warn('turn.autocheckpoint.failed', {
        steps,
        error: ErrorMessage.of(error),
      });
    }
  }

  /**
   * R1 挂起收尾（run 的挂起退出路径抽出）：落 turn_interrupted 事件并以 interrupted
   * outcome 关回合（不走 truncated/aborted/兜底总结语义）。
   * @param sessionId 会话 id。
   * @param progress 本回合进度。
   * @param pending 挂起项列表（并行批内可能有多项）。
   * @returns interrupted 回合结果。
   */
  private async closeSuspended(
    sessionId: string,
    { steps, claim }: TurnProgress,
    pending: readonly PendingRequest[],
  ): Promise<TurnOutcome> {
    this.recorder.turnInterrupted(pending, 'approval-suspended');
    return this.closer.close({
      sessionId,
      steps,
      usageTokens: this.spentTokens,
      aborted: false,
      truncated: false,
      finalText: undefined,
      verificationState: claim.verificationState,
      interrupted: true,
      pendingRequests: pending,
      stopReason: TurnStopReason.approvalSuspended,
    });
  }

  /**
   * V2 失控检测观测：true = 熔断（应退出循环）。   * nudge 决策把纠偏文本作为 user 消息注入（模型下一轮看到引导，换方法继续）。
   *
   * @param nudgedViolations 本回合已提醒过的违规种类（同一违规只提醒一次，P1-22）。
   * @returns 是否熔断。
   */
  private observeLoopGuard(nudgedViolations: Set<string>): boolean {
    if (this.loopGuard === undefined) {
      return false;
    }
    const decision: LoopDecision = this.loopGuard.observe({
      toolCalls: this.stepRunner.toolCallsOfLastStep,
      // 结果维度：同一份内容被反复取回（长会话主病）只能靠结果指纹发现。
      results: this.stepRunner.toolResultsOfLastStep,
    });
    if (decision.kind === 'allow') {
      return false;
    }
    if (decision.kind === 'nudge') {
      // 2026-11-07 审计 P1-22：软时限提醒此前**每步重复注入**（8 小时回合可累积数百条），
      // 与「只注入一条」的注释相反。同一违规每回合只发一次。
      if (nudgedViolations.has(decision.violation)) {
        return false;
      }
      nudgedViolations.add(decision.violation);
      this.recorder.diagnostics?.warn('turn.loopguard.nudge', { violation: decision.violation });
      // synthetic=true：模型要看到 nudge，但工具暴露 / repo-map 的「任务文本」推导必须跳过它。
      this.recorder.user(decision.message, undefined, undefined, true);
      return false;
    }
    this.recorder.diagnostics?.warn('turn.loopguard.abort', { violation: decision.violation });
    return true;
  }

  /** 回合收尾：有差异则广播 turn_diff 事件，随后重置追踪器（每回合独立计数）。
   * @returns 无返回值。
   */
  private emitTurnDiff(sessionId: string): void {
    if (this.turnDiff === undefined) {
      return;
    }
    const diff = this.turnDiff.getUnifiedDiff(sessionId);
    if (diff !== undefined) {
      this.recorder.turnDiff(diff);
    }
    this.turnDiff.reset(sessionId);
  }

  /** 回合末自动沉淀（#S28）：把自上次蒸馏以来的事件蒸馏为跨会话持久事实。
   * @returns 无返回值。
   */
  private async consolidateMemory(): Promise<void> {
    if (this.extractor === undefined || this.longTerm === undefined) {
      return;
    }
    const events = this.recorder.allEvents();
    if (events.length === 0) {
      return;
    }
    try {
      await this.stepRunner.consolidateMemory(this.extractor);
    } catch (error) {
      // 蒸馏失败（模型错误/解析失败）不致命：手动 remember 仍可用，跳过本回合自动沉淀。
      // 但必须可观测（2026-10-27 审计收口）：否则「记忆在沉淀」是假象，配置错/持续 4xx
      // 会长期无声失败。
      this.recorder.diagnostics?.warn('memory.consolidate.failed', {
        error: ErrorMessage.of(error),
      });
    }
  }
  /**
   * 回滚后重新对齐压缩游标（透传给 {@link StepRunner.rewindCompactionState}；
   * 语义与必要性见 {@link StepContextBuilder.rewindCompactionState}）。
   * @returns 无返回值。
   */
  public rewindCompactionState(): void {
    this.stepRunner.rewindCompactionState();
  }
}
