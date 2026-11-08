import type { AgentPort, AgentResult } from '../../contracts/ports/runtime/agent.ts';
import { GoalChecker } from './goalChecker.ts';
import { EvidenceLedger } from '../core/evidenceLedger.ts';
import { CANCELLED_BY_PARENT_MESSAGE } from '../subagent/subagentTypes.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';

/**
 * @beta
 * 自主目标循环默认最大迭代次数。
 */
export const DEFAULT_GOAL_MAX_ITERATIONS = 10;

import type { GoalRunnerOptions } from '../../contracts/ports/autonomy/goalRunnerOptions.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

export type { GoalRunnerOptions } from '../../contracts/ports/autonomy/goalRunnerOptions.ts';

/**
 * @beta
 * 自主目标循环结果。
 */
export interface GoalResult {
  /** 原始目标。 */
  readonly goal: string;
  /** 是否在预算内达成。 */
  readonly achieved: boolean;
  /** 实际执行的迭代次数。 */
  readonly iterations: number;
  /** 主会话 ID（跨迭代复用同一会话，模型拥有完整上下文）。 */
  readonly sessionId: string;
  /** 末轮模型产出文本。 */
  readonly finalText?: string | undefined;
  /** 终止原因（达成 / 达迭代上限 / 异常）。 */
  readonly reason: string;
}

/**
 * @beta
 * 自主目标循环：在无人逐步干预下朝目标反复推进，
 * 每轮跑一次回合、用 {@link GoalChecker} 判达成度，达成即停、否则续跑，
 * 直到达成或触及 {@link GoalRunnerOptions.maxIterations} 上限。
 *
 * 复用 {@link Agent} 主循环意味着自动继承上下文压缩、工具结果外溢、FFI 原生后端等全部既有能力，
 * 不另写一套——与 #76 子智能体同一思路，本类只负责「迭代驱动 + 达成判定」。
 */
export class GoalRunner {
  private readonly maxIterations: number;
  /** 父会话取消信号（缺省 undefined＝不传播取消）。 */
  private readonly signal: AbortSignal | undefined;

  public constructor(
    private readonly agent: AgentPort,
    private readonly checker: GoalChecker,
    options: GoalRunnerOptions = {},
  ) {
    this.maxIterations = options.maxIterations ?? DEFAULT_GOAL_MAX_ITERATIONS;
    this.signal = options.signal;
  }

  /**
   * 运行自主目标循环直到达成、达上限或父会话取消。
   * @param goal 目标描述
   * @returns 最终轮结果（达成与否、轮次、会话 id、结论）
   */
  public async run(goal: string): Promise<GoalResult> {
    // 2026-11-08 审计 P3：机械证据必须只看**本迭代**的事件。`AgentResult.events` 是
    // 整个会话的累计事件（resume 复用同一 sessionId），旧实现把整段历史喂给
    // `EvidenceLedger` ⇒ 第 1 轮的一次成功工具会让之后每一轮都「有成功证据」，
    // 后续整轮工具全失败也照样通过机械核验（假完成）。故记录每轮起点并切片。
    let turnStart = 0;
    const first = await this.agent.runTask(this.promptFor(goal, 1));
    let completed = 1;
    // 取消后不再跑达成度判定（判定本身要花一次模型调用，省下它）。
    if (this.isCancelled()) {
      return this.cancelled(goal, first, completed);
    }
    const achievedFirst = await this.check(first, goal, 1, turnStart);
    if (achievedFirst.achieved) {
      return achievedFirst;
    }
    let last = first;
    for (let i = 2; i <= this.maxIterations; i += 1) {
      // 父会话已取消：不再开启新迭代（每轮都是一次完整回合，提前收手即省下整轮 token）。
      if (this.isCancelled()) {
        return this.cancelled(goal, last, completed);
      }
      // 上一轮结果里的事件数 = 本轮回合在事件流中的起点（resume 返回历史 + 本轮新增）。
      turnStart = last.events.length;
      last = await this.agent.resume(last.sessionId, this.promptFor(goal, i));
      completed = i;
      if (this.isCancelled()) {
        return this.cancelled(goal, last, completed);
      }
      const checked = await this.check(last, goal, i, turnStart);
      if (checked.achieved) {
        return checked;
      }
    }
    if (this.isCancelled()) {
      return this.cancelled(goal, last, completed);
    }
    return {
      goal,
      achieved: false,
      iterations: this.maxIterations,
      sessionId: last.sessionId,
      finalText: last.finalText,
      reason: KernelTexts.get('goalRunner.run.reason.1', { arg0: String(this.maxIterations) }),
    };
  }

  /**
   * 父会话是否已取消（未注入取消信号时恒为 false）。
   * @returns 已取消为 true
   */
  private isCancelled(): boolean {
    return this.signal?.aborted === true;
  }

  /**
   * 封装「父取消」终止结果（诚实报告：未达成，原因是取消而非未达标）。
   * @param goal 目标描述
   * @param last 最后一轮 agent 产出
   * @param completed 已经完成的迭代轮数（取消发生在第 N 轮之前 ⇒ N-1）
   * @returns 终止原因标记为取消的 GoalResult
   */
  private cancelled(goal: string, last: AgentResult, completed: number): GoalResult {
    return {
      goal,
      achieved: false,
      // 2026-11-08 审计 P3：旧实现恒填 0——取消路径把「已经跑过几轮」谎报成「一轮没跑」，
      // 上层无法区分「刚启动就被取消」与「跑了 9 轮才被取消」，成本归因与续跑决策都失真。
      iterations: completed,
      sessionId: last.sessionId,
      finalText: last.finalText,
      reason: CANCELLED_BY_PARENT_MESSAGE,
    };
  }

  /**
   * 对一轮结果做达成判定并封装为 GoalResult。
   * @param outcome 本轮 agent 产出
   * @param goal 目标描述
   * @param iteration 当前轮次（从 1 起）
   * @param turnStart 本轮回合在 `outcome.events` 中的起点下标（0 = 会话首轮）
   * @returns 封装后的轮次结果
   */
  private async check(
    outcome: AgentResult,
    goal: string,
    iteration: number,
    turnStart: number,
  ): Promise<GoalResult> {
    // 只取本轮事件：`AgentResult.events` 是整会话累计（resume 复用同一 ID），
    // 用全量历史会把上一轮的成功工具算成本轮证据（见 `run` 顶部的审计说明）。
    const evidence = EvidenceLedger.summarize(outcome.events.slice(turnStart));
    // VER-03：有工具调用但全部失败 ⇒ 机械证据不通过，不让模型“嘴上达成”。
    const mechanicallyVerified = !evidence.hasToolCalls || evidence.hasSuccessfulTool;
    const check = await this.checker.check(goal, outcome.finalText ?? '', {
      mechanicallyVerified,
      ...(evidence.successfulTools.length > 0
        ? { evidence: evidence.successfulTools.join(KernelTexts.get('common.separator.ideographicComma')) }
        : {}),
    });
    return {
      goal,
      achieved: check.achieved,
      iterations: iteration,
      sessionId: outcome.sessionId,
      finalText: outcome.finalText,
      reason: check.achieved ? KernelTexts.get('goalRunner.check.reason.1') : KernelTexts.get('goalRunner.check.reason.2', { arg0: String(iteration) }),
    };
  }

  /**
   * 构造第 n 次迭代的提示词（首轮下达目标，后续轮基于已有进展续推）。
   * @param goal 目标描述
   * @param n 迭代轮次（从 1 起）
   * @returns 本轮提示词
   */
  private promptFor(goal: string, n: number): string {
    if (n === 1) {
      return HarnessTexts.goal('runnerFirstPrompt', { goal });
    }
    return HarnessTexts.goal('runnerIterationPrompt', { goal, n: String(n) });
  }
}
