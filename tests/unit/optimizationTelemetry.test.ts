import assert from 'node:assert/strict';
import { test } from 'vitest';
import { LongTaskMetrics } from '../../src/kernel/eval/longTaskCatalog/longTaskMetrics.ts';
import { TraceSpanBuilder } from '../../src/kernel/observability/traceSpanBuilder.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import { RetryingModel } from '../../src/kernel/adapters/model/retryingModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import type { ModelPort } from '../../src/contracts/ports/model/model.ts';

test('R31 首个增量前可重试，文本或半截工具入参已投递时必须有可撤销视图才能重放', async () => {
  for (const point of ['before', 'text', 'tool', 'missing-reset']) {
    let attempts = 0;
    const provider: ModelPort = {
      name: 'interrupted', generate: async () => ({}),
      stream: async (_request, callbacks) => {
        attempts++;
        if (attempts > 1) return { text: 'complete' };
        if (point === 'text') callbacks.onText('partial');
        if (point === 'tool' || point === 'missing-reset') callbacks.onToolInput?.({ id: 'one', partialJson: '{"path":' });
        throw new ModelCallError('interrupted', { retryable: true, status: 503,
          usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 } });
      },
    };
    const model = new RetryingModel(provider, { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 });
    const result = model.stream!({ messages: [], tools: [] }, {
      onText: () => {}, onToolInput: () => {}, allowReplayAfterDelivery: point === 'missing-reset',
    });
    if (point === 'before') assert.equal((await result).usage?.promptTokens, 2);
    else await assert.rejects(result, (error: unknown) =>
      error instanceof ModelCallError && !error.retryable && error.usage?.completionTokens === 1);
    assert.equal(attempts, point === 'before' ? 2 : 1);
  }
});

test('budget summary distinguishes measured budget compliance from unknown usage', () => {
  const result = LongTaskMetrics.budgetSummary([{ maxTokens: 10, runs: [
    { ok: true, tokens: 9, wallMs: 10 }, { ok: true, tokens: 12, wallMs: 20 },
    { ok: false, tokens: 8, wallMs: 30 }, { ok: true, tokens: 0, wallMs: 40 },
  ] }]);
  assert.equal(result.completedWithinBudget, 1);
  assert.equal(result.completedOverBudget, 1);
  assert.equal(result.unmeasuredRuns, 1);
  assert.equal(result.withinBudgetRate, 1 / 3);
  assert.equal(result.maxOvershootTokens, 2);
  assert.equal(result.p95WallMs, 40);
  assert.equal(LongTaskMetrics.budgetSummary([]).withinBudgetRate, null);
});

test('model trace uses measured call boundaries and latency', () => {
  const builder = new TraceSpanBuilder();
  builder.consume(eventFactory.model('timing', undefined, 'test', undefined, undefined, {
    startedAtMs: 1000, durationMs: 250, contextMs: 5.25, firstChunkMs: 30, attempts: 2, outcome: 'success',
  }));
  const span = builder.drain().find((item) => item.name === 'model.test');
  assert.ok(span);
  assert.equal(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano), 250_000_000n);
  assert.ok(span.attributes?.some((attribute) => attribute.key === 'model.firstChunkMs'));
  assert.equal(span.attributes?.find((attribute) => attribute.key === 'model.contextMs')?.value.doubleValue, 5.25);
});

test('stream retry retracts provisional text before a new attempt and marks exhaustion', async () => {
  let attempts = 0;
  let displayed = '';
  const provider: ModelPort = {
    name: 'retry-test', generate: async () => ({}),
    stream: async (_request, callbacks) => {
      attempts++;
      callbacks.onText(attempts === 1 ? 'partial' : 'complete');
      if (attempts === 1) throw new ModelCallError('temporary', { retryable: true, status: 503 });
      return { text: 'complete' };
    },
  };
  const model = new RetryingModel(provider, { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 });
  const output = await model.stream!({ messages: [], tools: [] }, {
    onText: (text) => { displayed += text; }, onReset: () => { displayed = ''; },
    allowReplayAfterDelivery: true,
  });
  assert.equal(displayed, output.text);
  assert.equal(output.attempts, 2);
  await assert.rejects(new RetryingModel({ name: 'fail', generate: async () => {
    throw new ModelCallError('temporary', { retryable: true, status: 503 });
  } }, { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 }).generate({ messages: [], tools: [] }),
  (error: unknown) => error instanceof ModelCallError && error.retryable && error.attemptsExhausted);
});

test('onReset 不再隐含允许重放：已投递增量后仍冻结为不可重试', async () => {
  let attempts = 0;
  const provider: ModelPort = {
    name: 'on-reset-only', generate: async () => ({}),
    stream: async (_request, callbacks) => {
      attempts++;
      callbacks.onText('half');
      throw new ModelCallError('terminated', { retryable: true });
    },
  };
  const model = new RetryingModel(provider, { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 });
  await assert.rejects(
    () => model.stream!({ messages: [], tools: [] }, {
      onText: () => undefined,
      onReset: () => undefined,
    }),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );
  assert.equal(attempts, 1, '只有 onReset（展示撤回）不足以授权再次计费');
});

test('retry deadline cancels the active call and prevents another attempt', async () => {
  let calls = 0;
  const provider: ModelPort = { name: 'deadline', generate: async (request) => {
    calls++;
    return await new Promise((_resolve, reject) => {
      request.signal!.throwIfAborted();
      request.signal!.addEventListener('abort', () => reject(request.signal!.reason), { once: true });
    });
  } };
  const model = new RetryingModel(provider, {
    maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, jitter: 0, maxElapsedMs: 30,
  });
  await assert.rejects(model.generate({ messages: [], tools: [] }), (error: unknown) =>
    error instanceof DOMException && error.name === 'TimeoutError');
  assert.equal(calls, 1);
});
