import { ErrorMessage } from '../util/errorMessage.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool.ts';
import type { CompletionGate, VerificationState } from '../../contracts/ports/runtime/completionGate.ts';
import type { CheckpointManagerPort } from '../../contracts/ports/runtime/checkpointManager.ts';
import type { ReviewPort } from '../../contracts/ports/tool/review.ts';
import { BudgetExceededError } from '../../contracts/ports/model/model.ts';
import { ModelCallError } from '../../contracts/errors/modelCallError.ts';
import type { StepRunner, StepOutcome } from './stepRunner.ts';
import type { SessionRecorder } from './sessionRecorder.ts';
import type { TurnDiffTrackerPort } from '../../contracts/ports/runtime/turnDiffTracker.ts';
import type { LongTermMemoryPort } from '../../contracts/ports/memory/longTermMemory.ts';
import type { MemoryExtractorPort } from '../../contracts/ports/memory/memoryExtractor.ts';
import type { WorkflowMemoryPort } from '../../contracts/ports/memory/workflowMemory.ts';
import type { TodoPort } from '../../contracts/ports/runtime/todo.ts';
import { WorkflowMemoryRecorder } from './workflowMemoryRecorder.ts';
import { EvidenceLedger } from './evidenceLedger.ts';
import { LoopGuard, type LoopDecision } from './loop/loopGuard.ts';
import type { EventPersister } from './loop/eventPersister.ts';
import type { TurnFailureLedger } from './turnFailureLedger.ts';
import { TurnCostEnvelope } from './loop/turnCostEnvelope.ts';
import {
  TurnCompletionJudge,
  type CompletionClaim,
} from './loop/turnCompletionJudge.ts';
import type { SteeringItem } from './steering/steeringQueue.ts';
import { StepCancellation } from './loop/stepCancellation.ts';
import type { ContextCacheReadout } from '../../contracts/ports/composition/contextCacheReadout.ts';
import type { ToolResultBudgetReadout } from '../../contracts/ports/composition/toolResultBudgetReadout.ts';
import { log } from '../util/logger.ts';

// 完成闸门契约已下沉到 `ports/runtime/completionGate.ts`（2026-09-27，修架构违规：契约留在 core
// 会逼适配器 import core）。此处原路径**继续导出**，保持既有公共 API 面不变。
export type { CompletionGate } from '../../contracts/ports/runtime/completionGate.ts';

/** 回合运行结果。 */
export interface TurnOutcome {
  readonly steps: number;
  readonly finalText?: string | undefined;
  /** 本回合累计模型 token 用量（V2.1；模型未上报 usage 时为 0）。 */
  readonly usageTokens: number;
  /** 是否因**步数耗尽**而收尾（未自然收敛）——调用方据此区分「完成」与「被截断」。 */
  readonly truncated: boolean;
  /** 是否因**失控熔断**而中断（同属「没做完」）。 */
  readonly aborted: boolean;
  /**
   * 本回合的**验证状态**（G3-V2，2026-10-03）：`not-run` / `failed` / `unverified`。
   *
   * 存在理由：完成闸门每回合至多跑一次，二次宣告完成会被放行——若不给这个字段，
   * 上层（子代理 / 工作流 / UI）只能把"放行"读成"验证通过"，正是假完成的落点。
   * `'unverified'` **不得**读成通过。缺省（undefined）＝ 未上报（兼容既有实现与测试）。
   */
  readonly verificationState?: VerificationState | undefined;
}

/**
 * 连续空响应（模型既无文本也无工具调用）的重试上限。 * 设有限值：空响应重试是有界的，避免整份步数预算被空转烧光；
 * 达上限即退出并由兜底总结收尾。
 */
const MAX_CONSECUTIVE_EMPTY = 3;


/** 回合执行器装配项（显式命名；13 项协作者不再以位置参数传递）。 */
export interface TurnRunnerOptions {
  /** 单步执行器（模型请求 + 工具执行的编排入口）。 */
  readonly stepRunner: StepRunner;
  /** 会话记录器（事件流事实源与广播出口）。 */
  readonly recorder: SessionRecorder;
  /** 步数上限；0/负数表示不限（终止由收敛/预算/护栏/取消决定）。 */
  readonly maxSteps: number;
  /** 回合级变更追踪器（#M5，可选）：回合结束时产出 unified diff 并广播。 */
  readonly turnDiff?: TurnDiffTrackerPort | undefined;
  /** 长期记忆端口（#S28，可选）：回合末蒸馏沉淀的目的地。 */
  readonly longTerm?: LongTermMemoryPort | undefined;
  /** 长期记忆蒸馏器（#S28，可选）：回合末把自上次以来的事件蒸馏为持久事实。 */
  readonly extractor?: MemoryExtractorPort | undefined;
  /**
   * 失控检测器（V2，可选）：同调用重复/循环模式/wall-clock 检测。
   * 首次触发注入纠偏 user 消息，连续触达上限才熔断退出——不误杀长任务。
   */
  readonly loopGuard?: LoopGuard | undefined;
  /** 增量持久化器（V2，可选）：每步 write-behind 落盘，回合末强 flush。 */
  readonly persister?: EventPersister | undefined;
  /** 回合 token 预算（V2.1，可选，0/缺省关闭）：累计 usage 超限即停止步进。 */
  readonly tokenBudget?: number | undefined;
  /** 回合成本信封（M57，可选）：基线差分超限即停止步进（硬门，事件如实留痕）。 */
  readonly turnCostEnvelope?: TurnCostEnvelope | undefined;
  /** 回合完成闸门（A1，可选）：模型声明完成时核验最近一次自验证（每回合至多一次）。 */
  readonly completionGate?: CompletionGate | undefined;
  /** Workflow Memory（P4，可选）：成功回合自动沉淀、下一回合按任务召回参考。 */
  readonly workflowMemory?: WorkflowMemoryPort | undefined;
  /** 自动检查点（LR-06，可选）：每 20 步落一次事件检查点；失败只告警。 */
  readonly autoCheckpoints?: CheckpointManagerPort | undefined;
  /** 独立审查端口（VER-06，可选）：完成声明时跑一次干净上下文审查。 */
  readonly reviewer?: ReviewPort | undefined;
  /** 是否把 reviewer 的 blocker/major 当阻断（默认 false = advisory）。 */
  readonly reviewBlock?: boolean | undefined;
  /** 待办端口（可选）：宣告完成时仍有 pending/in_progress 则注入一次纠偏。 */
  readonly todo?: TodoPort | undefined;
  /** 软 token 预算（可选，0 = 关闭）：只提醒收尾，不停止步进。 */
  readonly softTokenBudget?: number | undefined;
  /** 回合中 steering 队列（A8，可选）：只在步边界消费一条用户追加指令。 */
  readonly steering?: (() => SteeringItem | undefined) | undefined;
  /** 验证失败签名台账（U2-2 VRR-Stop）：缺省取跨回合共享单例。 */
  readonly failureLedger?: TurnFailureLedger | undefined;
}

/** 回合执行器：0..n 步，直到模型输出文本（任务完成）；`maxSteps > 0` 时才额外受步数上限约束。 */
export class TurnRunner {
  /**
   * 步级重试预算（M19-b）：`ModelCallError.retryable === true` 且已耗尽模型层重试时，
   * 在步级再给整个 step 一次数机会（重建上下文 + 重新调用）。每回合上限 2 次。
   */
  private static readonly MAX_STEP_RETRIES = 2;

  /** 单步执行器。 */
  private readonly stepRunner: StepRunner;
  /** 会话记录器。 */
  private readonly recorder: SessionRecorder;
  /** 本回合逐步捕获的缓存读数（M88 逐步入账；run 起点清空；可变数组 + 读时快照——二轮 P3-4 消除逐步展开拷贝）。 */
  private readonly turnReadouts: ContextCacheReadout[] = [];
  /** 已捕获读数对应的完成请求序号（捕获闸门：半途返回不得重复入账上一步读数）。 */
  private capturedRequestCount = 0;

  /**
   * 本回合逐步捕获的缓存读数（M88 逐步入账）。
   *
   * 旧口径（M64）只记**回合最后一步**——20 步回合的前 19 个请求（长会话命中率主体）
   * 完全不入 Σ；失败回合（异常上抛）整体不入账。现在每步完成即捕获，`Agent` 在收尾
   * （含失败路径）统一冲账进内核级台账。
   */
  public get readoutsOfTurn(): readonly ContextCacheReadout[] {
    return this.turnReadouts.slice();
  }

  /**
   * 本回合工具结果预算读数（M94）：`StepRunner.budgetReadoutOfTurn` 的透传（计量器随
   * StepRunner 逐回合新建，spill/trim/snip 在回合执行途中累入）。`Agent` 收尾冲账一次
   * （成功与失败路径都要）——单消费者，不要读两次。
   */
  public get budgetReadoutOfTurn(): ToolResultBudgetReadout | undefined {
    return this.stepRunner.budgetReadoutOfTurn;
  }

  /**
   * 捕获本步缓存读数：只在**确有新请求完成**时入列（`stepRunner.completedRequests` 闸门）——
   * 预算熔断等半途返回时 `usageOfLastStep`/`contextOfLastStep` 仍是上一步的值，
   * 直接捕获会重复入账虚增 Σ。消息/工具/间隔信号有则带上，「没测到」如实缺省、不臆造 0。
   */
  private captureStepReadout(): void {
    const completed = this.stepRunner.completedRequests;
    if (completed === this.capturedRequestCount) {
      return;
    }
    this.capturedRequestCount = completed;
    const context = this.stepRunner.contextOfLastStep;
    const usage = this.stepRunner.usageOfLastStep;
    if (context === undefined && usage === undefined) {
      return;
    }
    const gapMs = this.stepRunner.gapOfLastStep;
    this.turnReadouts.push({
      recordedAtMs: Date.now(),
      ...(context?.prefixReuseRatio !== undefined
        ? { prefixReuseRatio: context.prefixReuseRatio }
        : {}),
      ...(context?.toolsPrefixReuseRatio !== undefined
        ? { toolsPrefixReuseRatio: context.toolsPrefixReuseRatio }
        : {}),
      ...(usage?.promptTokens !== undefined ? { promptTokens: usage.promptTokens } : {}),
      ...(usage?.cachedPromptTokens !== undefined
        ? { cachedPromptTokens: usage.cachedPromptTokens }
        : {}),
      ...(gapMs !== undefined ? { gapMs } : {}),
    });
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
  /** 回合 token 预算（0 = 关闭）。 */
  private readonly tokenBudget: number;
  /** 回合成本信封（M57，可选；undefined = 关闭）。 */
  private readonly turnCostEnvelope: TurnCostEnvelope | undefined;
  /** 自动检查点（可选）。 */
  private readonly autoCheckpoints: CheckpointManagerPort | undefined;
  /** 完成判定器（证据下限 / 闸门 / reviewer / 待办）。 */
  private readonly completionJudge: TurnCompletionJudge;
  /** 软 token 预算（0 = 关闭）。 */
  private readonly softTokenBudget: number;
  /** steering 取件器（可选）。 */
  private readonly steering: (() => SteeringItem | undefined) | undefined;
  /** Workflow Memory 自动沉淀/召回器（未注入为 undefined）。 */
  private readonly workflowRecorder: WorkflowMemoryRecorder | undefined;
  /** 已用步级重试次数。 */
  private stepRetries = 0;

  /**
   * @param options 回合执行器装配项（协作者、预算、闸门、持久化与记忆端口）。
   */
  public constructor(options: TurnRunnerOptions) {
    this.stepRunner = options.stepRunner;
    this.recorder = options.recorder;
    this.maxSteps = options.maxSteps;
    this.turnDiff = options.turnDiff;
    this.longTerm = options.longTerm;
    this.extractor = options.extractor;
    this.loopGuard = options.loopGuard;
    this.persister = options.persister;
    this.tokenBudget = options.tokenBudget ?? 0;
    this.turnCostEnvelope = options.turnCostEnvelope;
    this.autoCheckpoints = options.autoCheckpoints;
    this.softTokenBudget = options.softTokenBudget ?? 0;
    this.steering = options.steering;
    this.completionJudge = new TurnCompletionJudge({
      recorder: options.recorder,
      completionGate: options.completionGate,
      turnDiff: options.turnDiff,
      reviewer: options.reviewer,
      reviewBlock: options.reviewBlock,
      todo: options.todo,
      failureLedger: options.failureLedger,
    });
    this.workflowRecorder =
      options.workflowMemory === undefined
        ? undefined
        : new WorkflowMemoryRecorder(options.workflowMemory);
  }

  /**
   * 取消断言（回合起点/步边界的公共入口；实现收敛在 `StepCancellation`）。
   * @param signal 取消信号（缺省视为未提供，不抛）。
   * @returns 无返回值（未取消时静默返回）。
   * @throws CancelledError signal 已取消时。
   */
  private static assertNotAborted(signal: AbortSignal | undefined): void {
    StepCancellation.throwIfCancelled(signal);
  }

  /** 运行一个回合。 */

  public async run(context: ToolContext): Promise<TurnOutcome> {
    log.debug('turn.start', { maxSteps: this.maxSteps });
    // 2026-11-11 审计 P1：取消可能发生在** hydrate/构造阶段**（resume 在 `await storage.load`
    // 时按 Stop、或进程 shutdown），此时令牌在回合开始前就已取消。旧实现只在模型/工具适配器
    // 内部看 signal，而本地模型/mock 未必看 ⇒ 取消被静默吞掉、回合照常产出「完成」结果。
    // 回合起点先验一次，把取消变成结构化 `CancelledError`（Agent 侧据此跳过「回合失败」留痕）。
    TurnRunner.assertNotAborted(context.signal);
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
    this.turnReadouts.length = 0;
    this.capturedRequestCount = 0;
    const workflow = await this.prepareWorkflow();
    // 标记回合起点：finalText 只认本回合产出的 assistant，避免 resume 时串到历史答案（#OBS-10）。
    this.recorder.markTurnStart();
    let steps = 0;
    let consecutiveEmpty = 0;
    let aborted = false;
    /** 是否**由模型产出结论**而结束（自然收敛）；`truncated` 取它的反。 */
    let converged = false;
    let usageTokens = 0;
    /** 待办纠偏是否已用过（每回合至多一次，避免把收尾卡死）。 */
    let todoReminded = false;
    /** 软 token 预算提醒是否已用过（每回合至多一次）。 */
    let softBudgetNudged = false;
    /** 本回合的完成判定状态（就地更新；用对象承载以便抽方法传引用）。 */
    const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
    /** 本回合已发过的 nudge 类型（同一违规每回合至多提醒一次，见 P1-22）。 */
    const nudgedViolations = new Set<string>();
    // 不限步数（0/undefined/负数都按不限处理）：终止由「模型产出结论 / 预算 / 行为护栏 / 取消」决定。
    try {
      while (!(this.maxSteps > 0) || steps < this.maxSteps) {
      // 步边界取消断言：上一步结束时按了 Stop 就不再发起下一步（不能指望模型适配器都看 signal）。
      TurnRunner.assertNotAborted(context.signal);
      const stepped = await this.stepOnce(context, steps, usageTokens);
      // M88 逐步入账：本步一旦确有请求完成就捕获读数（预算熔断的半途返回被闸门挡住）。
      this.captureStepReadout();
      if (stepped.budgetExceeded) break;
      steps += 1;
      const post = await this.postStep(steps, context, usageTokens, softBudgetNudged);
      usageTokens = post.usageTokens;
      softBudgetNudged = post.softBudgetNudged;
      if (post.stop) break;
      // 2026-11-07 审计 P1-21：插话消费旧实现直接 `continue`——该步的失控检测被整体跳过。
      // 现在只把「用户插话」记为一步信号，随后仍走同一套 outcome 处理（tool 步照常采样）。
      const steered = this.consumeSteering();
      if (stepped.outcome === 'tool') {
        consecutiveEmpty = 0;
        // V2 失控检测：观测本步工具调用，决定 放行/纠偏/熔断。
        if (this.observeLoopGuard(nudgedViolations)) {
          aborted = true;
          break;
        }
        continue;
      }
      if (stepped.outcome === 'text') {
        // 2026-11-11 审计 P2：文本步同样证明「模型有产出」——连续空响应计数必须
        // 归零，否则 empty/text/empty/text 交错时会被误判成「连续空转」提前止损。
        consecutiveEmpty = 0;
        // 用户刚插话：本步的「完成」不再可信，继续下一轮听用户的。
        if (steered) continue;
        const action = await this.completionJudge.judge(
          claim,
          context.sessionId,
          steps,
          todoReminded,
        );
        if (action !== 'done') {
          todoReminded ||= action === 'nudge';
          continue;
        }
        converged = true;
        break;
      } // 'empty'：模型既没给文本也没调工具（空响应/被安全过滤/上游截断）。
      // 旧行为是一步即 break —— 一轮昂贵的工具探索后只要模型吐个空响应就整轮没结果。
      // 改为有限重试；连续空转达上限则止损（避免把整个步数预算烧在空响应上）。
      consecutiveEmpty += 1;
      if (this.emptyStallReached(consecutiveEmpty, steps)) {
        break;
      }
      }
    } finally {
      // M92 二轮 P2-5：「请求完成但步后段抛错」（工具取消/审批路径）的读数经闸门补捕获——
      // 正常路径此处 serial 已一致（循环内已捕获）⇒ no-op；异常路径 serial 前进 ⇒ 补上。
      this.captureStepReadout();
    }
    // #OBS-9：本回合未产出任何文本时（模型一直在调工具、或连续空响应、或失控熔断），
    // 做一次「无工具」兜底调用强制总结。否则 finalText 为 undefined，用户侧就是
    // 「转了很久没有结果」。判据是「本回合没有文本」而非退出路径——三种退出路径
    // （步数耗尽 / 空转止损 / 失控熔断）都需要兜底；正常收敛不多花这一次调用。
    let finalText: string | undefined;
    try {
      finalText = await this.finalTextOf();
    } finally {
      // M92 二轮 P2-1：finalize 兜底请求（含两段式回退）的读数经闸门补捕获——
      // finalize 完成后已写 lastContext/lastUsage/gap（completedRequests 推进）；
      // finalize 异常（取消上抛）时已完成段同样入账。
      this.captureStepReadout();
    }
    // R10/A2（review P1）：兜底总结（步数耗尽 / 空转 / 失控）不经过
    // `CompletionJudge.handleClaim`，引用检查要在这里补一次：有文件写类成功 + 文本零引用
    // ⇒ unverified。只从 `not-run` 升级，不覆盖既有的 failed/gated 结论。
    if (finalText !== undefined && finalText.trim() !== '' && claim.verificationState === 'not-run') {
      const verdict = EvidenceLedger.citationVerdictOf(
        this.recorder.eventsSinceTurnStart(),
        finalText,
        { workspaceChanged: (this.turnDiff?.changedCount(context.sessionId) ?? 0) > 0 },
      );
      if (!verdict.ok) {
        claim.verificationState = 'unverified';
        log.warn('turn.citation.missing', { reason: verdict.reason ?? 'no-citation' });
      }
    }
    const outcome = await this.closeTurn({
      sessionId: context.sessionId,
      steps,
      usageTokens,
      aborted,
      // 未自然收敛（预算/失控/空转/步数上限任一）都要如实上报"没做完"。
      truncated: !converged,
      finalText,
      verificationState: claim.verificationState,
    });
    await this.captureWorkflow(workflow.task, workflow.start, outcome);
    return outcome;
  }

  /**
   * 步进一次（run 的循环体抽出）：BudgetedModel 抛 BudgetExceededError 时不再让整回合硬崩
   * （异常冒泡 → 用户颗粒无收），而是记录事件、报告熔断；调用方跳出循环，交由 finalize 兜底。
   * @param context 工具上下文。
   * @param steps 当前步号（日志用）。
   * @param usageTokens 累计用量（日志用）。
   * @returns 本步产出；budgetExceeded 为 true 时调用方应止损退出。
   */
  private async stepOnce(
    context: ToolContext,
    steps: number,
    usageTokens: number,
  ): Promise<{ outcome: StepOutcome; budgetExceeded: boolean }> {
    try {
      return { outcome: await this.stepRunner.run(context), budgetExceeded: false };
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        log.warn('turn.budget_exceeded', { steps, usageTokens });
        this.recorder.system(HarnessTexts.runtime('budgetExceededNotice'));
        return { outcome: 'empty', budgetExceeded: true };
      }
      // M19-b：可重试的模型错误（429/5xx/网络抖动，模型层退避已耗尽）不再杀死整个回合——
      // 步级限额重试（重建上下文 + 重新调用）；超限走既有回合失败落账（fail-closed 不变）。
      if (
        this.stepRetries < TurnRunner.MAX_STEP_RETRIES &&
        err instanceof ModelCallError &&
        err.retryable
      ) {
        this.stepRetries += 1;
        log.warn('turn.step_retry', {
          steps,
          attempt: this.stepRetries,
          status: err.status,
        });
        this.recorder.system(
          HarnessTexts.runtime('stepRetryNotice', {
            message: err.message,
            attempt: String(this.stepRetries),
            max: String(TurnRunner.MAX_STEP_RETRIES),
          }),
        );
        return this.stepOnce(context, steps, usageTokens);
      }
      throw err;
    }
  }

  /**
   * 单步之后的记账段（run 的循环体抽出）：checkpoint / usage 累计 / write-behind / 软硬预算。
   * @param steps 当前步号。
   * @param context 工具上下文（checkpoint 用 sessionId）。
   * @param usageTokens 累计到上一步的用量。
   * @param softBudgetNudged 软预算提醒是否已用过。
   * @returns 累计后的用量、软预算提醒态与「是否硬停」。
   */
  private async postStep(
    steps: number,
    context: ToolContext,
    usageTokens: number,
    softBudgetNudged: boolean,
  ): Promise<{ usageTokens: number; softBudgetNudged: boolean; stop: boolean }> {
    await this.maybeAutoCheckpoint(steps, context.sessionId);
    // V2.1 token 预算累计（B4）：usage 缺失的模型不计入（绝不臆造）。
    const stepUsage = this.stepRunner.usageOfLastStep;
    const total = stepUsage !== undefined ? usageTokens + stepUsage.totalTokens : usageTokens;
    // V2 增量持久化：每步安排 write-behind 落盘（崩溃最多丢一个批量窗口）。
    this.persister?.schedule();
    // 软预算只提醒、硬预算才停止：两步都集中在一个方法里，避免 run() 继续膨胀。
    const budget = this.applyTokenBudgets(total, steps, softBudgetNudged);
    // M57 回合成本信封：基线差分超限即停（硬门；事件如实留痕，不与 token 预算混算）。
    const envelopeStop = this.applyCostEnvelope();
    return { usageTokens: total, softBudgetNudged: budget.softNudged, stop: budget.stop || envelopeStop };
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
    log.warn('turn.envelope_exceeded', { envelopeUsd: envelope.limit });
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
    log.warn('turn.empty_step', {
      step: steps,
      consecutiveEmpty,
      maxConsecutiveEmpty: MAX_CONSECUTIVE_EMPTY,
    });
    return consecutiveEmpty >= MAX_CONSECUTIVE_EMPTY;
  }

  /**
   * 步边界消费一条 steering（A8）。
   *
   * 文本与附件一起作为**一条** user 消息记录，保证模型下一轮看到的补充内容与
   * 「用户正常发送」同构（2026-10-31：插话模式支持图片 / 视频 / GIF / 文件）。
   * @returns 是否注入了一条 user 消息（true ⇒ 下一步继续）。
   */
  private consumeSteering(): boolean {
    const item = this.steering?.();
    if (item === undefined) return false;
    this.recorder.user(item.text, item.images, item.files);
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

  /**
   * 回合是否值得作为「成功模板」沉淀进 workflow 记忆。
   *
   * 判据（缺一不可）：未截断、未熔断、且验证状态不是 `unverified` / `failed`——
   * 后两者都表示「本回合没有取得通过结论」，不得当作成功经验 prime 给后续回合。
   *
   * @param outcome 回合结果（只读三个判据字段）。
   * @returns 可作为成功模板时为 true。
   */
  public static isWorkflowSuccess(
    outcome: Pick<TurnOutcome, 'truncated' | 'aborted' | 'verificationState'>,
  ): boolean {
    return (
      !outcome.truncated &&
      outcome.aborted !== true &&
      outcome.verificationState !== 'unverified' &&
      outcome.verificationState !== 'failed'
    );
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
   * @param steps 当前步数。
   * @param softNudged 软预算是否已提醒过。
   * @returns 是否停止步进 + 更新后的软提醒标记。
   */
  private applyTokenBudgets(
    usageTokens: number,
    steps: number,
    softNudged: boolean,
  ): { readonly stop: boolean; readonly softNudged: boolean } {
    let nudged = softNudged;
    if (this.softTokenBudget > 0 && !nudged && usageTokens >= this.softTokenBudget) {
      nudged = true;
      log.warn('turn.soft_token_budget_nudge', {
        steps,
        usageTokens,
        softBudget: this.softTokenBudget,
      });
      this.recorder.system(
        HarnessTexts.runtime('softBudgetNotice', {
          usage: String(usageTokens),
          budget: String(this.softTokenBudget),
        }),
      );
    }
    if (this.tokenBudget > 0 && usageTokens >= this.tokenBudget) {
      log.warn('turn.token_budget_reached', { steps, usageTokens, budget: this.tokenBudget });
      this.recorder.system(
        HarnessTexts.runtime('hardBudgetNotice', {
          usage: String(usageTokens),
          budget: String(this.tokenBudget),
        }),
      );
      return { stop: true, softNudged: nudged };
    }
    return { stop: false, softNudged: nudged };
  }

  /**
   * 取本回合的最终文本（从 `run` 外移：铁律函数体上限，且这段是自洽的一件事）。
   *
   * 口径：优先取模型本轮产出的最后一条 assistant 文本；**一条都没有**时（模型一直在调工具、
   * 连续空响应、或失控熔断）做一次**无工具**的兜底调用（`StepRunner.finalize`），
   * 强制它把"已完成但未落盘"的改动与结论交接出来——否则用户侧就是"转了很久没有结果"。
   * @returns 最终文本；兜底也没产出时为 undefined。
   */
  private async finalTextOf(): Promise<string | undefined> {
    const existing = this.recorder.lastAssistantText();
    if (existing !== undefined && existing.trim() !== '') return existing;
    if (typeof this.stepRunner.finalize !== 'function') return existing;
    const summary = await this.stepRunner.finalize();
    return summary !== undefined && summary.trim() !== '' ? summary : existing;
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
      log.warn('turn.autocheckpoint.failed', {
        steps,
        error: ErrorMessage.of(error),
      });
    }
  }

  /**
   * 回合收尾（观测 → 落盘 flush → diff 广播 → 记忆蒸馏 → 组装结果）。
   *
   * 抽出的动因有两层：① `run` 已达函数体上限；② 收尾语义（含「是否被截断」的判定）集中一处，
   * 避免以后再加退出路径时漏带状态。
   * @param summary 本回合的收尾事实（步数 / token 用量 / 是否熔断 / 是否未自然收敛 / 最终文本）。
   * @returns 回合结果（`truncated` = 未自然收敛：预算熔断 / 失控熔断 / 空转止损 / 显式步数上限任一）。
   */
  private async closeTurn(summary: {
    readonly steps: number;
    readonly usageTokens: number;
    readonly aborted: boolean;
    /** 是否未自然收敛（预算/失控/空转/步数上限任一）——见调用点与返回值处的口径注释。 */
    readonly truncated: boolean;
    /** 本回合的验证状态（G3-V2）；`unverified` 不得读成通过。 */
    readonly verificationState?: VerificationState | undefined;
    readonly finalText: string | undefined;
    /** 本回合会话 id（变更追踪按会话分区，收尾必须带同一 id）。 */
    readonly sessionId: string;
  }): Promise<TurnOutcome> {
    log.info('turn.end', {
      steps: summary.steps,
      hasText: summary.finalText !== undefined,
      aborted: summary.aborted,
    });
    // V2：回合末强落盘 + 停止 write-behind 定时器（防泄漏）。
    if (this.persister !== undefined) {
      await this.persister.flush();
      this.persister.dispose();
    }
    this.emitTurnDiff(summary.sessionId);
    // 记忆蒸馏是 best-effort 后台任务（失败不致命，见 consolidateMemory 内部 try/catch）。
    // 异步化：不阻塞 turns.run 的 HTTP 响应——即便蒸馏因模型错误或挂起，也不影响
    // 任务结果（finalText/steps）正常返回，UI 不会卡在「处理中」。这是稳健性改进，
    // 与审批上行无关（审批闭环本身已验证正常）。
    // 兜底 catch 也留轨迹（2026-10-27 审计收口）：蒸馏链路长期无声失败
    // （extractor 配置错/模型持续 4xx）用户无从发现。
    void this.consolidateMemory().catch((error: unknown) => {
      log.warn('memory.consolidate.unhandled', {
        error: ErrorMessage.of(error),
      });
    });
    return {
      steps: summary.steps,
      finalText: summary.finalText,
      usageTokens: summary.usageTokens,
      // 「未自然收敛」= 本回合不是由模型产出结论而结束的：显式步数上限、token/成本预算熔断、
      // LoopGuard 失控熔断、连续空转止损都算。调用方（子代理 / 工作流步骤）据此避免把
      // 「跑满预算」当成「做完了」（2026-09-26 审计 F10；2026-10-15 去掉步数上限后，
      // 这条判断不能再只看步数——否则被预算掐断的回合会被读成完成）。
      truncated: summary.truncated,
      aborted: summary.aborted,
      // G3-V2：验证状态如实上抛（`unverified` 不得被上层读成"验证通过"）。
      verificationState: summary.verificationState,
    };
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
      log.warn('turn.loopguard.nudge', { violation: decision.violation });
      // synthetic=true：模型要看到 nudge，但工具暴露 / repo-map 的「任务文本」推导必须跳过它。
      this.recorder.user(decision.message, undefined, undefined, true);
      return false;
    }
    log.warn('turn.loopguard.abort', { violation: decision.violation });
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
      await this.extractor.consolidate(events, this.recorder.sessionId());
    } catch (error) {
      // 蒸馏失败（模型错误/解析失败）不致命：手动 remember 仍可用，跳过本回合自动沉淀。
      // 但必须可观测（2026-10-27 审计收口）：否则「记忆在沉淀」是假象，配置错/持续 4xx
      // 会长期无声失败。
      log.warn('memory.consolidate.failed', {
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
