import type { ContextCacheReadout } from '../../contracts/ports/composition/contextCacheReadout.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { ToolResultBudgetReadout } from '../../contracts/ports/composition/toolResultBudgetReadout.ts';
import type { CacheHitRateWatchPort } from '../../contracts/ports/telemetry/cacheHitRate/cacheHitRateWatchPort.ts';
import type { EvolutionController } from '../../contracts/ports/runtime/evolution.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { HarnessTexts } from './harnessTexts/harnessTexts.ts';
import type { AgentSessionOpen, AgentSessionRuntime } from './agentSessionRuntime.ts';
import type { TurnFinalizeResult } from "./agentTurnFinalizer/turnFinalizeResult.ts";
import type { AppendOnlyEventLog } from './appendOnlyEventLog.ts';
import type { LongHorizonPort } from './agentStepAssembler/longHorizonPort.ts';
import type { CancellationToken } from './loop/cancellationToken.ts';
import type { SessionRecorder } from './sessionRecorder.ts';
import { SteeringQueue } from './steering/steeringQueue.ts';
export type { AgentTurnFinalizerOptions } from "./agentTurnFinalizer/agentTurnFinalizerOptions.ts";
export type { TurnFinalizeResult } from "./agentTurnFinalizer/turnFinalizeResult.ts";

import type { AgentTurnFinalizerOptions } from "./agentTurnFinalizer/agentTurnFinalizerOptions.ts";

/**
 * 回合收尾协作者（R7 上帝类收口，从 `Agent` 按职责缝抽出）：
 * 一次接入「回合结束」的全部横切收尾——缓存读数入账与守卫判定、落盘反登记、
 * 长时程进度、插话释放、检索索引保全释放、失败留痕、进化闭环。
 *
 * 职责单一：只做「回合边界之后」的事，不做回合本身（`TurnRunner`）与装配
 * （`AgentStepAssembler.assemble`）。计量端口的拒绝由 Agent 处理，释放登记后向上传递。
 */
export class AgentTurnFinalizer {
  /** 预算降级等运行时读数（只读子集）。 */
  private readonly runtime: AttestRuntime;
  private readonly diagnostics: AgentTurnFinalizerOptions['diagnostics'];
  /** 长时程协议协调器。 */
  private readonly longHorizon: LongHorizonPort;
  /** 会话资源运行时。 */
  private readonly sessions: AgentSessionRuntime;
  /** 插话队列。 */
  private readonly steering: SteeringQueue;
  /** 缓存守卫观测器（M65，可选）：由组合根按门限注入，缺注入即关闭。 */
  private readonly cacheWatch: CacheHitRateWatchPort | undefined;

  /**
   * @param options 收尾协作者装配项。
   */
  public constructor(options: AgentTurnFinalizerOptions) {
    this.runtime = options.runtime;
    this.diagnostics = options.diagnostics ?? options.runtime.host?.log;
    this.longHorizon = options.longHorizon;
    this.sessions = options.sessions;
    this.steering = options.steering;
    // 阶段4-d-7（ADR-007）：缓存守卫观测器由组合根按门限构造注入，core 只认端口；
    // 缺注入即观测关闭（与门限未配置同语义，零行为变更）。
    this.cacheWatch = options.runtime.cacheHitRateWatch;
  }

  /**
   * M64/M65/M88：本回合全部缓存读数入账 + 门限活判定。
   *
   * M88 起逐步入账：`TurnRunner` 每步捕获（`readoutsOfTurn`），本方法统一冲账——20 步回合
   * 的全部请求都进 Σ（旧口径只记最后一步，长会话命中率被系统性低估）；失败回合由 `Agent`
   * catch 路径冲同一条列（观测面不做成功偏采样）。守卫判定每回合只做一次（累计值判定，
   * 不重复告警）。
   * @param readouts 回合执行器逐步捕获的读数（空数组 = 本回合未发请求）。
   * @returns 无返回值。
   */
  public recordCacheReadouts(readouts: readonly ContextCacheReadout[]): void {
    if (readouts.length === 0) {
      return;
    }
    for (const readout of readouts) {
      this.runtime.contextCacheReadout?.record(readout);
    }
    const cacheTotals = this.runtime.contextCacheReadout?.totals();
    if (this.cacheWatch === undefined || cacheTotals === undefined) {
      return;
    }
    // 分因信号取最后一读数（最新请求最接近告警时刻的成因）。
    // readouts 非空已由上一步保证，末元素必然存在。
    const last = readouts[readouts.length - 1] as ContextCacheReadout;
    this.cacheWatch.inspect({
      promptTokens: cacheTotals.promptTokens,
      cachedPromptTokens: cacheTotals.cachedPromptTokens,
      // review-r6 P1-1：累计面只收「已上报」的读数 ⇒ cached 字段必为真实上报
      // （分因不得再判 not-reported——"没读数"与"没命中"语义分离）。
      cachedPromptTokensReported: cacheTotals.cachedPromptTokens,
      calls: cacheTotals.calls,
      hitRate:
        cacheTotals.promptTokens > 0
          ? Math.round((cacheTotals.cachedPromptTokens / cacheTotals.promptTokens) * 1000) / 10
          : undefined,
      ...(last.prefixReuseRatio !== undefined ? { prefixReuseRatio: last.prefixReuseRatio } : {}),
      ...(last.gapMs !== undefined ? { gapMs: last.gapMs } : {}),
    });
  }

  /**
   * M94：本回合工具结果预算读数入账（单消费者——`StepRunner.budgetReadoutOfTurn`
   * 每回合只读一次）。失败回合同样入账（观测面不做成功偏采样）。
   * @param readout 回合级预算读数（零事件回合为 undefined——absent 不入账）。
   * @returns 无返回值。
   */
  public recordBudgetReadout(readout: ToolResultBudgetReadout | undefined): void {
    if (readout === undefined) {
      return;
    }
    this.runtime.toolResultBudgetReadout?.record(readout);
  }

  /**
   * 回合收尾（`continueSession` 的 finally 主体）：失败留痕由调用方 catch 负责，
   * 本方法只做「无论成败都要做」的横切收尾。
   *
   * 技能预授权（R7）的清空点就在这里：一轮结束即 `skillPreapproval.clear(sessionId)`，
   * 避免长会话里旧技能声明持续免审批（判据见 `tests/unit/skillPreapproval.test.ts`）。
   * @param args 收尾输入（会话 id、记录器、事件日志、登记项）。
   * @returns 落盘结果（open 抛错未登记时 undefined）。
   */
  public async finalize(args: {
    readonly sessionId: string;
    readonly recorder: SessionRecorder;
    readonly eventLog: AppendOnlyEventLog;
    readonly opened: AgentSessionOpen | undefined;
  }): Promise<TurnFinalizeResult> {
    const { sessionId, recorder, eventLog, opened } = args;
    // 2026-11-08 审计 P1：失败回合的出口也必须释放共享 `turnDiff` 基线——`closeTurn`
    // （`TurnRunner` 的正常收尾）在异常路径不会执行，留着会让下一回合误报 `turn_diff`。
    // 与 `TurnRunner.run` 的起点重置构成双保险（此处同时覆盖回合间窗口）。
    this.runtime.turnDiff?.reset(sessionId);
    // 长时程进度：只 append 一行摘要（用户提示 / 工具失败 / verify 结论），不写回上下文。
    // 只有真正登记成功的会话才需要（也才能）反登记；open 抛错时它已自行回滚。
    try {
      await this.longHorizon.finish(sessionId, recorder, opened?.entry.cancel.toAbortSignal());
      if (opened === undefined) return undefined;
      return await this.sessions.finish(sessionId, opened.entry, eventLog, opened.entry.persister);
    } finally {
      // 回合结束仍未消费的 steering（含图片/附件）必须释放：旧实现只在 `take` 抽空时删键，
      // 对未在跑会话 enqueue 的项会永久驻留（2026-11-10 内存审计）。丢弃要留痕，不静默。
      const droppedSteering = this.steering.clear(sessionId);
      if (droppedSteering > 0) {
        this.diagnostics?.warn('session.steering.dropped', { sessionId, count: droppedSteering });
      }
      // 回合结束：本会话文档重新进入检索索引的可淘汰集合。
      this.runtime.retrieval.releaseSession?.(sessionId);
      this.runtime.tools?.releaseVerification?.(sessionId);
      // 回合结束：技能预授权（R7）**一轮即失效**——`SessionInjector` 已按本回合 prompt 重新登记，
      // 不清就会让某回合注入过的技能在整个会话里持续免审批（任务早已转向，旧授权还挂着）。
      // 放在 finally 收尾的公共路径上：成功、失败、挂起三种回合出口都会走到这里。
      this.runtime.skillPreapproval?.clear(sessionId);
    }
  }

  /**
   * 任务完成后可选跑一轮进化闭环（autoRun 开启时）。异常被吞，绝不连累主任务。
   * @param sessionId 触发本轮进化的会话 ID，仅用于结构化日志关联。
   * @returns 无返回值。
   */
  public async runEvolutionIfEnabled(sessionId: string, turn?: { turnId: string; signal: AbortSignal }): Promise<void> {
    const evo: EvolutionController | undefined = this.runtime.evolution;
    if (evo === undefined || !evo.autoRun) {
      return;
    }
    try {
      const verdicts = await (this.runtime.evolutionCycle?.(sessionId, turn) ?? evo.cycle());
      const promoted = verdicts.filter((v) => v.promoted).length;
      const budget = evo.budgetUsed();
      this.diagnostics?.info('evolution.cycle', {
        sessionId,
        evaluated: verdicts.length,
        promoted,
        budget,
      });
    } catch (err) {
      this.diagnostics?.warn('evolution.cycle.failed', { sessionId, error: String(err) });
    }
  }

  /**
   * 回合失败留痕（静态：无状态）。
   * @param sessionId 会话 ID。
   * @param recorder 会话记录器（system 事件留痕）。
   * @param cancel 取消令牌（已取消则不留痕——取消是正常路径）。
   * @param error 回合异常。
   * @returns 无返回值。
   */
  public static noteTurnFailure(
    sessionId: string,
    recorder: SessionRecorder,
    cancel: CancellationToken,
    error: unknown,
  ): void {
    if (cancel.isCancelled) return;
    const message = ErrorMessage.of(error);
    recorder.diagnostics?.warn('session.turn.failed', { sessionId, error: message });
    recorder.system(HarnessTexts.turnFailure(message));
  }
}
