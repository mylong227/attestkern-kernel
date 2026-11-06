/**
 * 属性判据：0/1 背包选择器（最优性 / 可行性 / 确定性）。
 *
 * 用 n≤10 的暴力枚举作为裁判：动态规划的结果必须与「所有子集」的最优值逐位相同；
 * 同时校验结果本身可行（重量 ≤ 预算、下标合法且去重、value/weight 与选中项一致）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BudgetedKnapsack } from '../../src/kernel/util/budgetedKnapsack.ts';
import { property, type Random } from './harness.ts';

const bruteForce = (items: readonly { weight: number; value: number }[], capacity: number): number => {
  let best = 0;
  const total = 1 << items.length;
  for (let mask = 0; mask < total; mask += 1) {
    let weight = 0;
    let value = 0;
    for (let index = 0; index < items.length; index += 1) {
      if ((mask & (1 << index)) === 0) continue;
      const item = items[index]!;
      weight += item.weight;
      value += item.value;
    }
    if (weight <= capacity && value > best) best = value;
  }
  return best;
}

const randomItems = (random: Random): { id: string; weight: number; value: number }[] => {
  const count = random.int(0, 10);
  return Array.from({ length: count }, (_, index) => ({
    id: `i${String(index)}`,
    weight: random.int(1, 8),
    value: random.int(-5, 20),
  }));
}

test('math.knapsack.optimal：动态规划结果等于暴力枚举最优值', () => {
  property('背包最优性', 0x4b1d, 300, (random) => {
    const items = randomItems(random);
    const capacity = random.int(0, 25);
    const selection = BudgetedKnapsack.select(items, capacity);
    assert.equal(selection.value, bruteForce(items, capacity));
  });
});

test('math.knapsack.feasible：结果可行且 value/weight 与选中项一致', () => {
  property('背包可行性', 0x9e37, 300, (random) => {
    const items = randomItems(random);
    const capacity = random.int(0, 25);
    const selection = BudgetedKnapsack.select(items, capacity);
    assert.ok(selection.weight <= capacity);
    assert.deepEqual([...selection.indices].sort((a, b) => a - b), selection.indices);
    assert.equal(new Set(selection.indices).size, selection.indices.length);
    let value = 0;
    let weight = 0;
    for (const index of selection.indices) {
      assert.ok(index >= 0 && index < items.length);
      value += items[index]!.value;
      weight += items[index]!.weight;
    }
    assert.equal(selection.value, value);
    assert.equal(selection.weight, weight);
  });
});

test('math.knapsack.deterministic：同输入同输出', () => {
  property('背包确定性', 0x7777, 200, (random) => {
    const items = randomItems(random);
    const capacity = random.int(0, 25);
    assert.deepEqual(
      BudgetedKnapsack.select(items, capacity),
      BudgetedKnapsack.select(items, capacity),
    );
  });
});
