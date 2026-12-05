import assert from 'node:assert/strict';
import { test } from 'vitest';
import { TurnTokenBudget, type TurnCallKind } from '../../src/kernel/core/turn/turnTokenBudget.ts';
import { TokenBudgetExceededError } from '../../src/kernel/core/turn/tokenBudgetExceededError.ts';
import { TokenEstimator, type TokenAccountableMessage } from '../../src/kernel/context/tokenEstimator.ts';

/** 数调用次数的估算器：只加计数，口径沿用父类。 */
class CountingEstimator extends TokenEstimator {
  public messageEstimates: number = 0;
  public override estimateMessages(messages: readonly TokenAccountableMessage[]): number {
    this.messageEstimates += 1;
    return super.estimateMessages(messages);
  }
}

test('turn token limit reserves the existing soft/hard margin for finalization', () => {
  const estimator = new TokenEstimator();
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [], maxOutputTokens: 100 };
  const input = estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools));
  const budget = new TurnTokenBudget(estimator);
  assert.equal(budget.outputLimit(request), 100);
  budget.configure(input + 50, input + 40);
  assert.equal(budget.outputLimit(request), 40);
  assert.equal(budget.outputLimit(request, 'finalizing'), 50);
  budget.record(request, { usage: { promptTokens: input, completionTokens: 40, totalTokens: input + 40 } });
  assert.throws(() => budget.outputLimit(request), TokenBudgetExceededError);
});

test('unknown usage uses a conservative local estimate without fabricating provider usage', () => {
  const estimator = new TokenEstimator();
  const budget = new TurnTokenBudget(estimator);
  budget.configure(1000, 0);
  const request = { messages: [{ role: 'user' as const, content: 'some input' }], tools: [] };
  const before = budget.outputLimit(request, 'finalizing')!;
  const output = { text: 'some output' };
  budget.record(request, output);
  assert.ok(budget.outputLimit(request, 'finalizing')! < before);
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
  assert.equal(budget.outputLimit(request, 'finalizing'), raw * 2);
  budget.record(request, { usage: { promptTokens: raw, completionTokens: 0, totalTokens: raw } });
  assert.equal(budget.outputLimit(request, 'finalizing'), raw);
  budget.record(request, { usage: { promptTokens: raw, completionTokens: 0, totalTokens: raw } });
  assert.throws(() => budget.outputLimit(request, 'finalizing'), TokenBudgetExceededError);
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
  const first = { ...request, maxOutputTokens: budget.outputLimit({ ...request, maxOutputTokens: undefined }) };
  budget.record(first, { usage: { promptTokens: input, completionTokens: 20, totalTokens: step } });
  assert.equal(budget.nearSoftLimit, false);
  budget.record(request, { usage: { promptTokens: input, completionTokens: 20, totalTokens: step } });
  assert.equal(budget.nearSoftLimit, true);
  assert.equal(budget.outputLimit(request), 20, '提醒后仍有一次完整请求的空间');
});

test('wrap-up can use the reserved margin for verification while the hard limit remains active', () => {
  const estimator = new TokenEstimator();
  const budget = new TurnTokenBudget(estimator);
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [], maxOutputTokens: 20 };
  const input = estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools));
  const step = input + 20;
  budget.configure(step * 4, step * 3);
  for (let i = 0; i < 3; i += 1) budget.record(request, { usage: { promptTokens: input, completionTokens: 20, totalTokens: step } });
  assert.throws(() => budget.outputLimit(request), TokenBudgetExceededError);
  budget.enterWrapUp();
  assert.equal(budget.outputLimit(request), 20);
  budget.record(request, { usage: { promptTokens: input, completionTokens: 20, totalTokens: step } });
  assert.throws(() => budget.outputLimit(request), TokenBudgetExceededError);
  assert.throws(() => budget.outputLimit(request, 'finalizing'), TokenBudgetExceededError);
});

test('同一请求的输入估算只做一遍：放行与入账共用一次 estimateMessages（确定性工作量判据，不测墙钟）', () => {
  const calls = 6;
  const cases: readonly { kind: TurnCallKind; reported: boolean }[] = [
    { kind: 'step', reported: true }, { kind: 'step', reported: false },
    { kind: 'finalizing', reported: true }, { kind: 'finalizing', reported: false },
    // 辅助用途：放行时的字节预留本身含一次 estimateMessages；如实上报后入账不再预留。
    { kind: 'auxiliary', reported: true },
  ];
  for (const { kind, reported } of cases) {
    const counting = new CountingEstimator();
    const budget = new TurnTokenBudget(counting);
    budget.configure(1_000_000, 0);
    for (let call = 0; call < calls; call += 1) {
      const request = { messages: [{ role: 'user' as const, content: `消息 ${String(call)}` }], tools: [] };
      budget.outputLimit(request, kind);
      budget.record(request, reported ? { usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } } : { text: '输出' }, kind);
    }
    assert.equal(counting.messageEstimates, calls, `${kind} / ${reported ? '上报' : '未上报'}：每次模型调用的输入估算应恰为 1 次`);
  }
  // 对照：没配预算时账本不做任何估算（计数器确实接在账本的调用路径上）。
  const idle = new CountingEstimator();
  const unbudgeted = new TurnTokenBudget(idle);
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [] };
  unbudgeted.outputLimit(request);
  unbudgeted.record(request, { text: '输出' });
  assert.equal(idle.messageEstimates, 0);
});
