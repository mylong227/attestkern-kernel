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

test('observed prompt underestimation reduces later request capacity before sending', () => {
  const estimator = new TokenEstimator();
  const budget = new TurnTokenBudget(estimator);
  const request = { messages: [{ role: 'user' as const, content: 'some input' }], tools: [] };
  const raw = estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools));
  budget.configure(raw * 6, 0);
  budget.record(request, { usage: { promptTokens: raw * 2, completionTokens: 0, totalTokens: raw * 2 } });
  assert.equal(budget.contextLimit(raw), Math.floor(raw * 1.5));
  assert.equal(budget.outputLimit(request, true), raw * 2);
  budget.record(request, { usage: { promptTokens: raw, completionTokens: 0, totalTokens: raw } });
  assert.equal(budget.outputLimit(request, true), raw);
  budget.record(request, { usage: { promptTokens: raw, completionTokens: 0, totalTokens: raw } });
  assert.throws(() => budget.outputLimit(request, true), TokenBudgetExceededError);
});

test('recovery preserves observed output capacity when the host has no explicit output cap', () => {
  const estimator = new TokenEstimator();
  const budget = new TurnTokenBudget(estimator);
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [] };
  const prompt = estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools));
  budget.configure(1000, 0);
  budget.record(request, { usage: { promptTokens: prompt, completionTokens: 100, totalTokens: prompt + 100 } });
  assert.equal(budget.contextLimit(), 1000 - prompt - 200);
});

test('soft-budget warning becomes visible before preflight can block the next request', () => {
  const estimator = new TokenEstimator();
  const budget = new TurnTokenBudget(estimator);
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [], maxOutputTokens: 20 };
  const input = estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools));
  const step = input + 20;
  budget.configure(step * 4, step * 3);
  assert.equal(budget.nearSoftLimit, false);
  const first = { ...request, maxOutputTokens: budget.outputLimit({ ...request, maxOutputTokens: undefined }, false) };
  budget.record(first, { usage: { promptTokens: input, completionTokens: 20, totalTokens: step } });
  assert.equal(budget.nearSoftLimit, false);
  budget.record(request, { usage: { promptTokens: input, completionTokens: 20, totalTokens: step } });
  assert.equal(budget.nearSoftLimit, true);
  assert.equal(budget.outputLimit(request, false), 20, '提醒后仍有一次完整请求的空间');
});

test('wrap-up can use the reserved margin for verification while the hard limit remains active', () => {
  const estimator = new TokenEstimator();
  const budget = new TurnTokenBudget(estimator);
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [], maxOutputTokens: 20 };
  const input = estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools));
  const step = input + 20;
  budget.configure(step * 4, step * 3);
  for (let i = 0; i < 3; i += 1) budget.record(request, { usage: { promptTokens: input, completionTokens: 20, totalTokens: step } });
  assert.throws(() => budget.outputLimit(request, false), TokenBudgetExceededError);
  budget.enterWrapUp();
  assert.equal(budget.outputLimit(request, false), 20);
  budget.record(request, { usage: { promptTokens: input, completionTokens: 20, totalTokens: step } });
  assert.throws(() => budget.outputLimit(request, false), TokenBudgetExceededError);
  assert.throws(() => budget.outputLimit(request, true), TokenBudgetExceededError);
});
