import assert from 'node:assert/strict';
import { test } from 'vitest';
import { TurnTokenBudget } from '../../src/kernel/core/turn/turnTokenBudget.ts';
import { TokenBudgetExceededError } from '../../src/kernel/core/turn/tokenBudgetExceededError.ts';
import { TokenEstimator } from '../../src/kernel/context/tokenEstimator.ts';

test('turn token limit reserves the existing soft/hard margin for finalization', () => {
  const estimator = new TokenEstimator();
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [], maxOutputTokens: 100 };
  const input = estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools));
  const budget = new TurnTokenBudget(estimator);
  assert.equal(budget.outputLimit(request, false), 100);
  budget.configure(input + 50, input + 40);
  assert.equal(budget.outputLimit(request, false), 40);
  assert.equal(budget.outputLimit(request, true), 50);
  budget.record(request, { usage: { promptTokens: input, completionTokens: 40, totalTokens: input + 40 } });
  assert.throws(() => budget.outputLimit(request, false), TokenBudgetExceededError);
});

test('unknown usage uses a conservative local estimate without fabricating provider usage', () => {
  const estimator = new TokenEstimator();
  const budget = new TurnTokenBudget(estimator);
  budget.configure(1000, 0);
  const request = { messages: [{ role: 'user' as const, content: 'some input' }], tools: [] };
  const before = budget.outputLimit(request, true)!;
  const output = { text: 'some output' };
  budget.record(request, output);
  assert.ok(budget.outputLimit(request, true)! < before);
  assert.equal('usage' in output, false);
});
