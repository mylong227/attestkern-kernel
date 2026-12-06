/**
 * BudgetedKnapsack 的兜底分支（覆盖补齐，不改变实现）。
 *
 * 覆盖：空输入、全部超预算（atLeastOne 开/关）、零价值导致 DP 一项不选、
 * 非有限价值/零重量被过滤、超大规模走贪心回退。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BudgetedKnapsack } from '../../src/kernel/util/budgetedKnapsack.ts';

test('空输入：不选任何项', () => {
  assert.deepEqual(BudgetedKnapsack.select([], 10), { indices: [], value: 0, weight: 0 });
});

test('全部超预算：atLeastOne=false 为空；true 保留价值最高的一项', () => {
  const items = [
    { id: 'a', value: 10, weight: 100 },
    { id: 'b', value: 30, weight: 200 },
  ];
  assert.deepEqual(BudgetedKnapsack.select(items, 10), { indices: [], value: 0, weight: 0 });
  assert.deepEqual(BudgetedKnapsack.select(items, 10, true), { indices: [1], value: 30, weight: 200 });
});

test('零价值项：DP 一项不选；atLeastOne=true 时回退到单项', () => {
  const items = [{ id: 'zero', value: 0, weight: 1 }];
  assert.deepEqual(BudgetedKnapsack.select(items, 5), { indices: [], value: 0, weight: 0 });
  assert.deepEqual(BudgetedKnapsack.select(items, 5, true), { indices: [0], value: 0, weight: 1 });
});

test('非有限价值/零重量被过滤；正常项照常选中', () => {
  const items = [
    { id: 'nan', value: Number.NaN, weight: 1 },
    { id: 'zero-weight', value: 5, weight: 0 },
    { id: 'ok', value: 7, weight: 2 },
  ];
  assert.deepEqual(BudgetedKnapsack.select(items, 10), { indices: [2], value: 7, weight: 2 });
});

test('超大规模走贪心回退：仍给出预算内选择', () => {
  const items = [
    { id: 'a', value: 5, weight: 1 },
    { id: 'b', value: 9, weight: 2 },
  ];
  const selection = BudgetedKnapsack.select(items, 3_000_000);
  assert.equal(selection.weight <= 3_000_000, true);
  assert.equal(selection.value > 0, true);
});
