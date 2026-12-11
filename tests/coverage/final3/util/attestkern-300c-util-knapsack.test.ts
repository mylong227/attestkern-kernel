/**
 * attestkern-300c / util：预算背包残余分支（过滤边界 / atLeastOne 兜底 / 贪心回退）。
 *
 * 背景：`budgetedKnapsack` 在全量基线里仍缺 6 语句 / 10 分支。补的是
 *  - eligible 过滤的三类拒绝（非有限价值、零重量、超预算）；
 *  - 空输入 / 稀疏数组的最优单项兜底；
 *  - DP 选中负价值时 `atLeastOne` 的兜底；
 *  - 超过 DP 单元上限走贪心回退。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { KnapsackItem } from '../../../../src/kernel/util/budgetedKnapsack.ts';
import { BudgetedKnapsack } from '../../../../src/kernel/util/budgetedKnapsack.ts';

test('空输入：无 fallback 项时返回空选择（atLeastOne 开关不影响）', () => {
  assert.deepEqual(BudgetedKnapsack.select([], 10), { indices: [], value: 0, weight: 0 });
  assert.deepEqual(BudgetedKnapsack.select([], 10, true), { indices: [], value: 0, weight: 0 });
});

test('过滤边界：非有限价值 / 零重量 / 超预算一律剔除', () => {
  const items: KnapsackItem[] = [
    { id: 'nan', weight: 1, value: Number.NaN },
    { id: 'inf', weight: 1, value: Number.POSITIVE_INFINITY },
    { id: 'zero', weight: 0, value: 100 },
    { id: 'heavy', weight: 11, value: 100 },
    { id: 'ok', weight: 1, value: 3 },
  ];
  // 预算 10：只有 ok 合法；heavy 超预算、zero 重量为 0、nan/inf 非有限。
  assert.deepEqual(BudgetedKnapsack.select(items, 10), { indices: [4], value: 3, weight: 1 });
  // 预算 0：正重量项全部被过滤；零重量项仍可被「至少一项」兜底选中（重量 0 不占预算）。
  assert.deepEqual(BudgetedKnapsack.select(items, 0, true), {
    indices: [2],
    value: 100,
    weight: 0,
  });
});

test('稀疏数组：不存在的槽位在最优单项兜底里被跳过', () => {
  const sparse = new Array<KnapsackItem>(2);
  sparse[1] = { id: 'only', weight: 5, value: 4 };
  assert.deepEqual(BudgetedKnapsack.select(sparse, 1, true), {
    indices: [1],
    value: 4,
    weight: 5,
  });
});

test('atLeastOne：全被过滤且存在有限价值项时保留价值最高者', () => {
  const result = BudgetedKnapsack.select(
    [
      { id: 'bad', weight: 0, value: Number.NaN },
      { id: 'small', weight: 100, value: 2 },
      { id: 'large', weight: 200, value: 9 },
    ],
    10,
    true,
  );
  assert.deepEqual(result.indices, [2]);
  assert.equal(result.value, 9);
  assert.equal(result.weight, 200);
  // atLeastOne=false 时同一输入必须为空（不塞超预算项）。
  assert.deepEqual(BudgetedKnapsack.select([{ id: 'x', weight: 100, value: 2 }], 10), {
    indices: [],
    value: 0,
    weight: 0,
  });
});

test('容量归整：小数向下取整、负数按 0 处理', () => {
  const items: KnapsackItem[] = [
    { id: 'a', weight: 1, value: 1 },
    { id: 'b', weight: 2, value: 2 },
  ];
  assert.deepEqual(BudgetedKnapsack.select(items, 3.9), { indices: [0, 1], value: 3, weight: 3 });
  assert.deepEqual(BudgetedKnapsack.select(items, -5), { indices: [], value: 0, weight: 0 });
});

test('DP 兜底：负价值项导致 DP 不选任何项时，atLeastOne 仍保留一项', () => {
  const result = BudgetedKnapsack.select([{ id: 'neg', weight: 1, value: -5 }], 1, true);
  assert.deepEqual(result.indices, [0]);
  assert.equal(result.value, -5);
  assert.equal(result.weight, 1);
});

test('贪心回退：超过 DP 单元上限时按价值密度挑选且不超预算', () => {
  const items = Array.from({ length: 3000 }, (_unused, index) => ({
    id: `i${String(index)}`,
    weight: 1000,
    value: 1 + (index % 5),
  }));
  const result = BudgetedKnapsack.select(items, 2000);
  assert.ok(result.weight <= 2000, '贪心结果必须满足预算');
  assert.ok(result.indices.length >= 1, '预算装得下就至少选一项');
  assert.deepEqual(result.indices, [...result.indices].sort((a, b) => a - b), '下标必须升序');
});

