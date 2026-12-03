import assert from 'node:assert/strict';
import { test } from 'vitest';
import { CostBudget } from '../../src/kernel/adapters/model/costBudget.ts';
import { BudgetExceededError } from '../../src/contracts/ports/model/model.ts';

test('hard budget admits concurrent affordable calls and rejects overbooking', async () => {
  const budget = new CostBudget(1, new Map([['test', { inputPer1M: 1, outputPer1M: 1 }]]));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let started = 0;
  const execute = async (): Promise<number> => {
    started++;
    await gate;
    budget.record('test', { promptTokens: 100_000, completionTokens: 0, totalTokens: 100_000 });
    return started;
  };
  const first = budget.runMetered('test', 200_000, 200_000, execute);
  const second = budget.runMetered('test', 200_000, 200_000, execute);
  try {
    assert.equal(started, 2);
    await assert.rejects(budget.runMetered('test', 200_000, 200_000, execute), BudgetExceededError);
    assert.equal(started, 2);
  } finally { release(); }
  await Promise.all([first, second]);
  assert.equal(budget.spentUsd, 0.2);
  await budget.runMetered('test', 200_000, 200_000, async () => 'settled');
});

test('hard budget releases failed and cancelled reservations', async () => {
  const budget = new CostBudget(1, new Map([['test', { inputPer1M: 1, outputPer1M: 1 }]]));
  const cancelled = new DOMException('cancelled', 'AbortError');
  await assert.rejects(budget.runMetered('test', 400_000, 400_000, async () => { throw cancelled; }), (error) => error === cancelled);
  assert.equal(await budget.runMetered('test', 400_000, 400_000, async () => 'released'), 'released');
});

test('invalid input estimates cannot poison the reservation balance', async () => {
  const budget = new CostBudget(1, new Map([['test', { inputPer1M: 1, outputPer1M: 1 }]]));
  let calls = 0;
  for (const tokens of [NaN, Infinity, -1]) {
    await assert.rejects(budget.runMetered('test', tokens, 10, async () => { calls++; }), BudgetExceededError);
  }
  assert.equal(calls, 0);
  assert.equal(await budget.runMetered('test', 1, 10, async () => 'valid'), 'valid');
});
