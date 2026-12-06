/**
 * 覆盖补收口（批次 400b）：`util/concurrency/ucb1Bandit.ts` 残余分支。
 *
 * 基线（rows11）：0 语句 / 7 分支。补的是：越界臂的统计防御（未知臂按 0 计），
 * 并让选择/记账路径不再依赖「数组下标可能缺失」的假分支。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Ucb1Bandit } from '../../../../src/kernel/util/concurrency/ucb1Bandit.ts';

test('statsOf：未参与过（越界）的臂按 0 统计而不是抛错', () => {
  const bandit = new Ucb1Bandit(2);
  assert.deepEqual(bandit.statsOf(9), { pulls: 0, rewardSum: 0, mean: 0 });
  assert.deepEqual(bandit.statsOf(-1), { pulls: 0, rewardSum: 0, mean: 0 });
});

test('record：非有限奖励按 0、有限奖励夹取，总 pull 自洽', () => {
  const bandit = new Ucb1Bandit(1);
  bandit.record(0, Number.POSITIVE_INFINITY);
  bandit.record(0, 0.25);
  assert.deepEqual(bandit.statsOf(0), { pulls: 2, rewardSum: 0.25, mean: 0.125 });
  assert.equal(bandit.totalPulls(), 2);
});
