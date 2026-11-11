/**
 * 失败回合不得把变更基线泄漏给下一回合（2026-11-08 审计 P1 回归）。
 *
 * `TurnDiffTracker` 经 `runtime.turnDiff` **跨回合共享**，而旧实现只在 `closeTurn` 里
 * `reset()`——回合抛异常时那条路径根本不会执行。于是失败回合留下的 baseline/current 被带进
 * 下一回合：下一回合哪怕一个文件都没写，回合末也会产出一份属于上一回合的 `turn_diff`，
 * 完成判定器还会据此误判「本回合改过文件」而平白跑一次 turn-end 验证。
 *
 * 修复：`TurnRunner.run` 在**回合起点**重置（`closeTurn` 的收尾重置保留）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';
import { TurnDiffTracker } from '../../src/kernel/core/turnDiffTracker.ts';
import { SessionRecorder } from '../../src/kernel/core/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { StepRunner } from '../../src/kernel/core/stepRunner.ts';

/** 本文件的会话 id（变更追踪按会话分区，读写必须同键）。 */
const SESSION = 'sess-turn-diff-reset';

/**
 * 脚本化单步执行器：第 1 回合「写文件后抛错」，之后每回合只产出文本。
 *
 * 只实现 `TurnRunner` 实际消费的成员（本用例不注入 loopGuard，故不读 toolCalls 观测）。
 */
class ScriptedStepRunner {
  public readonly toolCallsOfLastStep: readonly never[] = [];
  public readonly toolResultsOfLastStep: readonly never[] = [];
  public readonly usageOfLastStep: undefined = undefined;
  public calls = 0;

  /**
   * @param turnDiff 共享的回合变更追踪器（模拟真实工具钩子登记写入）。
   */
  public constructor(private readonly turnDiff: TurnDiffTracker) {}

  /**
   * @returns 文本步（第 1 回合先登记写入再抛错）。
   * @throws Error 第 1 回合模拟模型/工具链路崩溃。
   */
  public async run(): Promise<'text'> {
    this.calls += 1;
    if (this.calls === 1) {
      this.turnDiff.recordBaseline(SESSION, '/ws/first-turn.ts', null);
      this.turnDiff.noteWrite(SESSION, '/ws/first-turn.ts', 'export const firstTurn = 1;\n');
      throw new Error('回合 1 崩了');
    }
    return 'text';
  }

  /**
   * @returns 兜底总结文本。
   */
  public async finalize(): Promise<string> {
    return '第二回合完成';
  }
}

test('失败回合的写入基线不得泄漏：下一回合无写入时不得产出 turn_diff', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), SESSION);
  const turnDiff = new TurnDiffTracker();
  const step = new ScriptedStepRunner(turnDiff) as unknown as StepRunner;
  const runner = new TurnRunner({
    stepRunner: step,
    recorder,
    maxSteps: 2,
    turnDiff,
  });

  await assert.rejects(
    runner.run({ sessionId: SESSION, workspaceRoot: '/ws' }),
    /回合 1 崩了/u,
    '第 1 回合异常必须按原语义上抛',
  );
  // 异常出口没有 closeTurn：旧实现会留下 '/ws/first-turn.ts' 的 current 快照。
  const leaked = turnDiff.changedPaths(SESSION);
  assert.deepEqual(leaked, ['/ws/first-turn.ts'], '前提：失败回合确实留下了基线（否则测不到泄漏）');

  const second = await runner.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  assert.equal(second.steps, 1, '第 2 回合应正常收尾');

  const diffs = log.byType('turn_diff');
  assert.equal(
    diffs.length,
    0,
    '第 2 回合一个文件都没写，不得产出含有第 1 回合文件的 turn_diff（基线泄漏）',
  );
  assert.equal(turnDiff.changedCount(SESSION), 0, '收尾后追踪器必须回到空状态');
});
