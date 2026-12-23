/**
 * 自主目标循环的证据/轮次计数（2026-11-08 审计 P3 回归）。
 *
 * 背景 1（跨轮证据污染）：`AgentResult.events` 是**整个会话**的累计事件（resume 复用同一
 * sessionId），旧实现把整段历史喂给 `EvidenceLedger` ⇒ 第 1 轮的一次成功工具会让之后
 * 每一轮都「有成功证据」；某轮工具全失败也照样通过机械核验（假完成）。
 * 背景 2（取消轮次谎报）：`cancelled()` 恒填 `iterations: 0`，上层无法区分「刚启动就被取消」
 * 与「跑了 9 轮才被取消」。
 *
 * 本文件用「会记录模型调用次数的 GoalChecker」直接观测机械核验是否短路。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { GoalRunner } from '../../src/kernel/autonomy/goalRunner.ts';
import { GoalChecker } from '../../src/kernel/autonomy/goalChecker.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import { CANCELLED_BY_PARENT_MESSAGE } from '../../src/kernel/subagent/subagentTypes.ts';
import type { AgentPort } from '../../src/contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ModelOutput } from '../../src/contracts/ports/model/model.ts';
import type { ModelPort } from '../../src/contracts/ports/model/model.ts';

/** 判定模型：恒回答 NO，并记录被调用次数（= 机械核验是否放行到语义判定）。 */
class CountingModel implements ModelPort {
  public readonly name = 'counting-no';
  public calls = 0;

  /**
   * @returns 恒「未达成」的判定文本。
   */
  public async generate(): Promise<ModelOutput> {
    this.calls += 1;
    return { text: 'NO 未达成（未取得可验证结论）' };
  }
}

/** 按调用顺序返回预设结果的 AgentPort 桩。 */
class QueuedAgent implements AgentPort {
  public calls = 0;
  public cursor = 0;

  /**
   * @param results 预设结果队列（runTask + 每次 resume 各取一条）。
   * @param onCall 第 n 次调用后的回调（用于在指定轮次触发父取消）。
   */
  public constructor(
    private readonly results: readonly AgentResult[],
    private readonly onCall?: (callIndex: number) => void,
  ) {}

  /**
   * @returns 下一条预设结果。
   * @throws Error 队列耗尽（说明循环比预期多跑了一轮）。
   */
  private next(): AgentResult {
    const result = this.results[this.cursor];
    this.cursor += 1;
    if (result === undefined) {
      throw new Error(`QueuedAgent 结果队列耗尽（第 ${String(this.cursor)} 次调用）`);
    }
    return result;
  }

  /**
   * @returns 新会话回合结果。
   */
  public async runTask(): Promise<AgentResult> {
    this.calls += 1;
    const result = this.next();
    this.onCall?.(this.calls);
    return result;
  }

  /**
   * @returns 续跑回合结果。
   */
  public async resume(): Promise<AgentResult> {
    this.calls += 1;
    const result = this.next();
    this.onCall?.(this.calls);
    return result;
  }

  /**
   * @returns 分叉回合结果（本用例不使用）。
   */
  public async fork(): Promise<AgentResult> {
    return this.next();
  }

  /**
   * @returns 空事件（本用例不使用）。
   */
  public async replay(): Promise<readonly SessionEvent[]> {
    return [];
  }

  /**
   * @returns 空事件（本用例不使用）。
   */
  public async eventsOf(): Promise<readonly SessionEvent[]> {
    return [];
  }

  public async resumeSuspended(): Promise<AgentResult> {
    return this.next();
  }

  /**
   * @returns 无返回值（本用例经 AbortSignal 取消）。
   */
  public cancelCurrentRun(): void {
    // 无操作
  }
}

const SESSION_ID = 'sess-goal-evidence';

/** 第 1 轮：一次成功工具（构成有效证据）。 */
const successfulTurn: readonly SessionEvent[] = [
  eventFactory.toolCall(SESSION_ID, 'c1', 'read_file', { path: 'a.ts' }),
  eventFactory.toolResult(SESSION_ID, 'c1', true, '文件内容'),
];

/** 第 2 轮：只有一次失败工具（不构成证据）。 */
const failedTurn: readonly SessionEvent[] = [
  eventFactory.toolCall(SESSION_ID, 'c2', 'read_file', { path: 'b.ts' }),
  eventFactory.toolResult(SESSION_ID, 'c2', false, undefined, 'boom'),
];

test('机械证据只看当前迭代：第 2 轮工具全失败时不得被第 1 轮的成功工具背书', async () => {
  const first: AgentResult = {
    sessionId: SESSION_ID,
    finalText: '第一轮产出',
    steps: 1,
    events: successfulTurn,
  };
  // resume 返回的是累计事件（历史 + 本轮）：与真实 Agent 语义一致。
  const second: AgentResult = {
    sessionId: SESSION_ID,
    finalText: '第二轮产出',
    steps: 1,
    events: [...successfulTurn, ...failedTurn],
  };
  const model = new CountingModel();
  const runner = new GoalRunner(new QueuedAgent([first, second]), new GoalChecker(model), {
    maxIterations: 2,
  });

  const result = await runner.run('修复 bug');

  assert.equal(result.achieved, false);
  assert.equal(result.iterations, 2);
  assert.equal(
    model.calls,
    1,
    '第 2 轮只有失败工具 ⇒ 机械证据不通过，必须短路（旧实现会拿第 1 轮成功工具背书并调用模型）',
  );
});

test('取消轮次如实上报：跑完 3 轮后取消 → iterations = 3（不是 0）', async () => {
  const controller = new AbortController();
  const results: readonly AgentResult[] = [1, 2, 3, 4, 5].map((iteration) => ({
    sessionId: SESSION_ID,
    finalText: `第 ${String(iteration)} 轮产出`,
    steps: 1,
    events: [],
  }));
  const model = new CountingModel();
  const agent = new QueuedAgent(results, (callIndex) => {
    if (callIndex === 3) {
      controller.abort('user');
    }
  });
  const runner = new GoalRunner(agent, new GoalChecker(model), {
    maxIterations: 5,
    signal: controller.signal,
  });

  const result = await runner.run('跨轮推进的目标');

  assert.equal(result.achieved, false);
  assert.equal(result.iterations, 3, '取消发生在第 4 轮启动前 ⇒ 已完成 3 轮');
  assert.equal(result.reason, CANCELLED_BY_PARENT_MESSAGE);
  assert.equal(model.calls, 2, '第 3 轮取消后不得再跑达成度判定（省一次模型调用）');
});
