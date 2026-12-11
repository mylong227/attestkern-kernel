/**
 * 派生用量回灌：子代理消耗必须进入父回合账本，否则父级硬预算看不到派生成本。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SubagentOrchestrator } from '../../src/kernel/subagent/subagentOrchestrator.ts';
import type { SubagentResult } from '../../src/kernel/subagent/subagentTypes.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import { SubagentTool } from '../../src/kernel/adapters/tool/workflow/subagentTool.ts';
import { TokenEstimator } from '../../src/kernel/context/tokenEstimator.ts';
import { TurnTokenBudget } from '../../src/kernel/core/turn/turnTokenBudget.ts';

const resultOf = (usageTokens?: number): SubagentResult => ({
  ok: true,
  sessionId: 'child',
  output: 'done',
  steps: 1,
  durationMs: 1,
  depth: 1,
  events: [],
  ...(usageTokens === undefined ? {} : { usageTokens }),
});

const toolOf = (result: SubagentResult): SubagentTool => {
  const orchestrator = {
    run: async (): Promise<SubagentResult> => result,
  } as unknown as SubagentOrchestrator;
  return new SubagentTool(orchestrator);
};

const contextOf = (sink: number[]): ToolContext => ({
  sessionId: 'parent',
  workspaceRoot: '/tmp',
  onDerivedUsage: (tokens) => sink.push(tokens),
});

test('子代理 usage 回灌父回合回调', async () => {
  const sink: number[] = [];
  const tool = toolOf(resultOf(321));
  const result = await tool.handle(
    { id: 'c1', name: 'subagent', arguments: { task: 'do it' } },
    contextOf(sink),
  );
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(sink, [321]);
});

test('子代理未上报 usage 时不回灌（不臆造 0）', async () => {
  const sink: number[] = [];
  const tool = toolOf(resultOf());
  await tool.handle(
    { id: 'c2', name: 'subagent', arguments: { task: 'do it' } },
    contextOf(sink),
  );
  assert.deepEqual(sink, []);
});

test('失败子代理已产生的 usage 仍回灌（ok=false 不代表零成本）', async () => {
  const sink: number[] = [];
  const tool = toolOf({ ...resultOf(42), ok: false, error: 'child failed' });
  const result = await tool.handle(
    { id: 'c3', name: 'subagent', arguments: { task: 'do it' } },
    contextOf(sink),
  );
  assert.equal(result.ok, false);
  assert.deepEqual(sink, [42]);
});

test('账本：recordDerived 同时推进实测与预算口径，非法值忽略', () => {
  const budget = new TurnTokenBudget(new TokenEstimator());
  budget.configure(10_000, 0);
  assert.equal(budget.measuredTokens, 0);
  budget.recordDerived(1200);
  assert.equal(budget.measuredTokens, 1200);
  budget.recordDerived(-5);
  budget.recordDerived(Number.NaN);
  assert.equal(budget.measuredTokens, 1200);
  // 预算口径同步前进：上下文可用额度必须比未入账时更小。
  const after = budget.contextLimit();
  const fresh = new TurnTokenBudget(new TokenEstimator());
  fresh.configure(10_000, 0);
  assert.ok(after !== undefined && after < (fresh.contextLimit() ?? Number.POSITIVE_INFINITY));
});
