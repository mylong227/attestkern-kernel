/**
 * 覆盖补收口（批次 400b）：`autonomy/workflowPriority.ts` 残余分支。
 *
 * 基线（rows11）：0 语句 / 8 分支。补的是：环兜底、未知依赖、未知 id/缺 rank 的排序回退；
 * 同时删除「rank 少项防御」死代码（levelOf 对每个 step 必然落 memo）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { WorkflowPriority } from '../../../../src/kernel/autonomy/workflowPriority.ts';
import type { WorkflowStep } from '../../../../src/contracts/ports/autonomy/workflowStep.ts';

/** 造步骤。 */
const step = (id: string, dependsOn?: string[]): WorkflowStep => ({
  id,
  prompt: id,
  ...(dependsOn !== undefined ? { dependsOn } : {}),
});

test('rank：环输入走 visiting 兜底且仍覆盖全部步骤', () => {
  const rank = WorkflowPriority.rank([step('A', ['B']), step('B', ['A'])]);
  assert.equal(rank.size, 2);
  assert.ok((rank.get('A') ?? 0) >= 1);
  assert.ok((rank.get('B') ?? 0) >= 1);
});

test('rank：未知依赖被忽略，不产生幽灵子节点', () => {
  const rank = WorkflowPriority.rank([step('A', ['missing'])]);
  assert.equal(rank.size, 1);
  assert.equal(rank.get('A'), 1);
});

test('order：rank 缺项按 1、未声明 id 保留，并保持稳定', () => {
  const rank = WorkflowPriority.rank([step('A'), step('B', ['A'])]);
  assert.deepEqual(WorkflowPriority.order(['B', 'A'], rank), ['A', 'B']);
  assert.deepEqual(WorkflowPriority.order(['X', 'A'], new Map([['A', 2]])), ['A', 'X']);
  assert.deepEqual(WorkflowPriority.order(['unknown'], new Map()), ['unknown']);
  assert.deepEqual(WorkflowPriority.order(['X', 'A'], new Map()), ['X', 'A']);
  assert.deepEqual(WorkflowPriority.order(['A', 'X'], new Map()), ['A', 'X']);
  assert.deepEqual(
    WorkflowPriority.order(['X', 'Y', 'Z'], new Map([['Y', 5]])),
    ['Y', 'X', 'Z'],
  );
});
