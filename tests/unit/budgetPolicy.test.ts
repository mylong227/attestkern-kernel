/**
 * `BudgetPolicy` 判据（R11/B1）：预算建议必须可复算、可解释、对坏样本 fail-closed。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BudgetPolicy } from '../../scripts/eval/lib/budgetPolicy.mjs';

test('nearest-rank p95 + 20% 余量 + 向上取整到 10K', () => {
  // 5 个样本：p95 rank = ceil(0.95*5) = 5 ⇒ 取最大值 65,000；×1.2 = 78,000 ⇒ 80,000。
  const verdict = BudgetPolicy.recommend([61_000, 65_000, 64_000, 62_000, 28_000]);
  assert.ok(verdict !== undefined);
  assert.equal(verdict.p95, 65_000);
  assert.equal(verdict.budget, 80_000);
  assert.equal(verdict.samples, 5);
});

test('低于下限的样本被抬到 30K；预算永不低于下限', () => {
  const verdict = BudgetPolicy.recommend([10_000]);
  assert.ok(verdict !== undefined);
  assert.equal(verdict.p95, 10_000);
  assert.equal(verdict.budget, 30_000);
});

test('空样本 / 全非法样本 ⇒ undefined（不许拿默认值冒充测量）', () => {
  assert.equal(BudgetPolicy.recommend([]), undefined);
  assert.equal(BudgetPolicy.recommend([0, -1, Number.NaN, Number.POSITIVE_INFINITY]), undefined);
});

test('异常值被过滤，且不影响其余样本的 p95', () => {
  const verdict = BudgetPolicy.recommend([60_000, 0, -5, 70_000, Number.NaN]);
  assert.ok(verdict !== undefined);
  assert.equal(verdict.samples, 2);
  assert.equal(verdict.p95, 70_000);
  assert.equal(verdict.budget, 90_000);
});
