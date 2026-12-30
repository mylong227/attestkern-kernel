/**
 * 覆盖率补测（wave3 / models）：路由/能力探针/预算/重试/适配器注册表等装饰器与编排层。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { configBuilder } from '../../../../src/kernel/config/configBuilder.ts';
import { BudgetModelAssembler } from '../../../../src/kernel/config/budgetModelAssembler.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';

import type {
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelUsage,
  StreamCallbacks,
} from '../../../../src/contracts/ports/model/model.ts';
import { BudgetExceededError, ModelCallError } from '../../../../src/contracts/ports/model/model.ts';
import { AttestError, ErrorCode } from '../../../../src/contracts/errors/attestError.ts';
import { ModelAdapterRegistry, createModelAdapterRegistry } from '../../../../src/kernel/adapters/model/modelAdapterRegistry.ts';
import { ModelCapabilityProbe } from '../../../../src/kernel/adapters/model/modelCapabilityProbe.ts';
import { ModelRouter } from '../../../../src/kernel/adapters/model/modelRouter.ts';
import { BudgetedModel } from '../../../../src/kernel/adapters/model/budgetedModel.ts';
import { CostBudget } from '../../../../src/kernel/adapters/model/costBudget.ts';
import { CostBudgetDegradeAdapter } from '../../../../src/kernel/adapters/model/costBudgetDegradeAdapter.ts';
import { RetryingModel } from '../../../../src/kernel/adapters/model/retryingModel.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import type { RouterEntry } from '../../../../src/contracts/ports/model/routerEntry.ts';

const request = (content = 'hi'): ModelRequest => ({
  messages: [{ role: 'user', content }],
  tools: [],
});

test('降级保留失败模型用量和物理次数，已交付文本不切换模型', async () => {
  const fail = async (): Promise<never> => {
    throw new ModelCallError('retry', { status: 503, retryable: true, attempts: 2,
      usage: { promptTokens: 35, completionTokens: 5, totalTokens: 40 } });
  };
  let delivered = false;
  let calls = 0;
  const ok = async () => {
    calls += 1;
    return { text: 'ok', usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 } };
  };
  const first = { name: 'a', generate: fail, stream: async (_request: ModelRequest, callbacks: StreamCallbacks) => {
    if (delivered) callbacks.onText('partial');
    return fail();
  } };
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'a', adapter: first }, { model: 'b', adapter: { name: 'b', generate: ok, stream: ok } },
  ] });
  const onText = (text: string) => assert.equal(text, 'partial');
  for (const result of [await router.generate(request()), await router.stream(request(), { onText })]) {
    assert.equal(result.usage?.totalTokens, 55);
    assert.equal(result.attempts, 3);
  }
  delivered = true;
  await assert.rejects(router.stream(request(), { onText }), { attempts: 2, usage: { promptTokens: 35, completionTokens: 5, totalTokens: 40 } });
  assert.equal(calls, 2);
  const cancelled = new AbortController();
  const abort = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'a', adapter: { name: 'a', generate: async () => { cancelled.abort(); return fail(); } } },
    { model: 'b', adapter: { name: 'b', generate: ok } },
  ] });
  await assert.rejects(abort.generate({ ...request(), signal: cancelled.signal }),
    { name: 'CancelledError', attempts: 2, usage: { promptTokens: 35, completionTokens: 5, totalTokens: 40 } });
  assert.equal(calls, 2);
  const exhausted = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'a', adapter: first }, { model: 'b', adapter: { name: 'b', generate: fail } },
  ] });
  await assert.rejects(exhausted.generate(request()), { attempts: 4, usage: { promptTokens: 70, completionTokens: 10, totalTokens: 80 } });
});

const meteredRetry = (call: () => Promise<ModelOutput>, limit = 1) => BudgetModelAssembler.assemble({
  workspaceRoot: process.cwd(), maxSteps: 2, storage: new MemoryStorage(),
  model: { name: 'metered', generate: call, stream: call },
  modelRetryMaxAttempts: 2, modelRetryBaseDelayMs: 0, modelCircuitBreakerThreshold: 1,
  costBudgetUsd: limit, costBudgetOnExceed: 'fail',
  routePricing: { metered: { inputPer1M: 0, outputPer1M: 1_000 } },
});

const paidFailure = (): ModelCallError => new ModelCallError('charged', {
  retryable: true, usage: { promptTokens: 0, completionTokens: 10, totalTokens: 10 },
});

test('硬预算拒绝不触发下游熔断，后续可负担的小请求仍能执行', async () => {
  const call = vi.fn<() => Promise<ModelOutput>>().mockResolvedValue({ text: 'ok' });
  const { model } = meteredRetry(call, 0.01);
  await assert.rejects(model.generate({ ...request(), maxOutputTokens: 11 }), BudgetExceededError);
  await model.generate({ ...request(), maxOutputTokens: 10 });
  assert.equal(call.mock.calls.length, 1);
});

test('取消保留已知费用并释放本次预占，后续请求可使用余额', async () => {
  const controller = new AbortController();
  const call = vi.fn<() => Promise<ModelOutput>>().mockImplementationOnce(async () => {
    controller.abort();
    throw paidFailure();
  }).mockResolvedValue({ text: 'ok' });
  const { model, costBudget } = meteredRetry(call, 0.02);
  const input = { ...request(), maxOutputTokens: 10 };
  await assert.rejects(model.generate({ ...input, signal: controller.signal }), { name: 'CancelledError' });
  assert.equal(costBudget?.spentUsd, 0.01);
  await model.generate(input);
  assert.equal(call.mock.calls.length, 2);
});

test('额度充足时各次已知用量只结算一次，包括失败后成功', async () => {
  const call = vi.fn<() => Promise<ModelOutput>>().mockRejectedValueOnce(paidFailure())
    .mockResolvedValue({ text: 'ok', usage: { promptTokens: 1, completionTokens: 3, totalTokens: 4 } });
  const { model, costBudget } = meteredRetry(call, 0.02);
  const result = await model.generate({ ...request(), maxOutputTokens: 10 });
  assert.equal(result.usage?.completionTokens, 13);
  assert.equal(result.usage?.estimated, undefined);
  assert.equal(costBudget?.totalCompletionTokens, 13);
  assert.equal(costBudget?.spentUsd.toFixed(6), '0.013000');
});

for (const streaming of [false, true]) {
  const run = (model: ModelPort): Promise<ModelOutput> => {
    const input = { ...request(), maxOutputTokens: 10 };
    return streaming ? model.stream!(input, { onText: () => undefined }) : model.generate(input);
  };

  test(`硬预算在每次模型调用前生效，额度耗尽不再重试（stream=${streaming}）`, async () => {
    const call = vi.fn<() => Promise<ModelOutput>>().mockRejectedValueOnce(paidFailure())
      .mockResolvedValue({ text: 'must not run' });
    const { model, costBudget } = meteredRetry(call, 0.01);
    await assert.rejects(run(model), BudgetExceededError);
    assert.equal(call.mock.calls.length, 1);
    assert.equal(costBudget?.spentUsd, 0.01);
    assert.equal(costBudget?.totalCompletionTokens, 10);
  });

  test(`普通异常不能丢失先前已结算用量（stream=${streaming}）`, async () => {
    const failure = new TypeError('terminal');
    const call = vi.fn<() => Promise<ModelOutput>>().mockRejectedValueOnce(paidFailure()).mockRejectedValue(failure);
    const { model, costBudget } = meteredRetry(call);
    await assert.rejects(run(model), (error) => error === failure);
    assert.equal(call.mock.calls.length, 2);
    assert.equal(costBudget?.spentUsd, 0.01);
  });

  test(`重试成功缺用量时单独估算本次，并保留前次用量（stream=${streaming}）`, async () => {
    const reply = { text: 'local reply' };
    const control = await run(meteredRetry(async () => reply).model);
    assert.ok(control.usage?.estimated && control.usage.completionTokens > 0);
    const call = vi.fn<() => Promise<ModelOutput>>().mockRejectedValueOnce(paidFailure()).mockResolvedValue(reply);
    const { model, costBudget } = meteredRetry(call);
    const result = await run(model);
    const tokens = 10 + control.usage.completionTokens;
    assert.equal(result.usage?.estimated, true);
    assert.equal(result.usage?.completionTokens, tokens);
    assert.equal(result.attempts, 2);
    assert.equal(costBudget?.totalCompletionTokens, tokens);
    assert.equal(costBudget?.spentUsd.toFixed(6), (tokens / 1_000).toFixed(6));
  });
}

test('装配链分别按路由实际单价收费，重试层不重复计算前序用量', async () => {
  const unavailable: ModelPort = {
    name: 'adapter',
    generate: async () => { throw new ModelCallError('offline', {
      retryable: true, usage: { promptTokens: 35, completionTokens: 5, totalTokens: 40 },
    }); },
  };
  const available = { name: 'adapter', generate: async () => ({
    text: 'ok', usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
  }) };
  const spy = vi.spyOn(configBuilder, 'buildRouterAdapter')
    .mockReturnValueOnce(unavailable).mockReturnValueOnce(available);
  try {
    const { costBudget, model } = BudgetModelAssembler.assemble({
      workspaceRoot: process.cwd(), maxSteps: 2, storage: new MemoryStorage(), model: available,
      costBudgetUsd: 1, modelRouter: { strategy: 'health-fallback', entries: [
        { model: 'a', pricing: { inputPer1M: 1, outputPer1M: 1 } },
        { model: 'b', pricing: { inputPer1M: 2, outputPer1M: 2 } },
      ] },
    });
    const result = await new RetryingModel(model).generate(request());
    assert.equal(result.attempts, 2);
    assert.equal(result.usage?.totalTokens, 55);
    assert.equal(costBudget?.totalPromptTokens, 47);
    assert.equal(costBudget?.totalCompletionTokens, 8);
    assert.equal(costBudget?.spentUsd.toFixed(6), '0.000070');
  } finally { spy.mockRestore(); }
});

test('降级以普通 HTTP 错误结束时保留实际次数、状态和原始异常', async () => {
  for (const retry of [false, true]) for (const streaming of [false, true]) {
    const cause = Object.freeze(Object.assign(new Error('bad request'), { status: 400 }));
    const call = vi.fn<() => Promise<never>>()
      .mockRejectedValueOnce(new ModelCallError('down', { retryable: true })).mockRejectedValue(cause);
    const router = new ModelRouter({ strategy: 'health-fallback', entries: ['a', 'b'].map((model) =>
      ({ model, adapter: { name: model, generate: call, stream: call } })) });
    const target = retry ? new RetryingModel(router) : router;
    await assert.rejects(streaming ? target.stream!(request(), { onText: () => {} }) : target.generate(request()),
      { status: 400, cause, retryable: false, usage: undefined, attempts: 2 });
    assert.equal(call.mock.calls.length, 2);
  }
});

test('按成本选择时，失败请求已发生的用量也会影响下一次路由', async () => {
  const failure = new ModelCallError('partial', {
    retryable: false, usage: { promptTokens: 10, completionTokens: 1, totalTokens: 11 },
  });
  const price = { inputPer1M: 1, outputPer1M: 1 };
  const router = new ModelRouter({ strategy: 'least-cost', entries: [
    entryOf('charged', failure, { pricing: price }), entryOf('other', outputOf('ok'), { pricing: price }),
  ] });
  await assert.rejects(router.generate(request()), (err) => err === failure);
  assert.equal((await router.generate(request())).text, 'ok');
});

test('路由收到取消但没有用量时保留取消语义和实际次数', async () => {
  for (const retry of [false, true]) for (const streaming of [false, true]) {
    const controller = new AbortController();
    const call = vi.fn(async (): Promise<never> => {
      controller.abort();
      throw new ModelCallError('retry', { retryable: true });
    });
    const router = new ModelRouter({ strategy: 'health-fallback', entries: ['a', 'b'].map((model) =>
      ({ model, adapter: { name: model, generate: call, stream: call } })) });
    const target = retry ? new RetryingModel(router) : router;
    const input = { ...request(), signal: controller.signal };
    await assert.rejects(streaming ? target.stream!(input, { onText: () => {} }) : target.generate(input),
      { name: 'CancelledError', retryable: false, usage: undefined, attempts: 1 });
    assert.equal(call.mock.calls.length, 1);
  }
});

test('流式路由跳过非流式模型，已交付的文本或工具增量遇到普通 503 不重发', async () => {
  const cause = Object.assign(new Error('interrupted'), { status: 503 });
  const send = vi.fn();
  const fallback = vi.fn(async () => ({ text: 'unexpected' }));
  const first: ModelPort = { name: 'live', generate: fallback, stream: async (_req, callbacks) => {
    callbacks.onText('partial');
    callbacks.onToolInput?.({ partialJson: '{' });
    throw cause;
  } };
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'batch', adapter: { name: 'batch', generate: fallback } },
    { model: 'live', adapter: first },
    { model: 'next', adapter: { name: 'next', generate: fallback, stream: fallback } },
  ] });
  await assert.rejects(new RetryingModel(router).stream!(request(), { onText: send }),
    { cause, status: 503, attempts: 1, retryable: false });
  assert.deepEqual(send.mock.calls, [['partial']]);
  assert.equal(fallback.mock.calls.length, 0);
});

test('路由保留没有用量的领域错误，空拒绝原因不会触发外层重试', async () => {
  const failure = new AttestError(ErrorCode.NOT_READY, 'unavailable');
  const call = vi.fn<() => Promise<never>>().mockRejectedValueOnce(failure).mockRejectedValue(null);
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'a', adapter: { name: 'a', generate: call } },
  ] });
  await assert.rejects(router.generate(request()), (error) => error === failure);
  await assert.rejects(new RetryingModel(router).generate(request()), { retryable: false, attempts: 1 });
  assert.equal(call.mock.calls.length, 2);
});

test('工具输入已投递时不切换，取消退避也保留已发生的用量', async () => {
  const usage = { promptTokens: 3, completionTokens: 1, totalTokens: 4 };
  const fail = async (): Promise<never> => { throw new ModelCallError('retry', { retryable: true, usage }); };
  const first: ModelPort = { name: 'a', generate: fail, stream: async (_req, callbacks) => {
    callbacks.onToolInput?.({ partialJson: '{' });
    return fail();
  } };
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'a', adapter: first }, { model: 'b', adapter: { name: 'b', generate: fail, stream: fail } },
  ] });
  const seen: string[] = [];
  await assert.rejects(router.stream(request(), { onText: () => {}, onToolInput: (d) => seen.push(d.partialJson) }),
    { attempts: 1, usage });
  assert.deepEqual(seen, ['{']);
  const signal = new AbortController();
  const retry = new RetryingModel(first, undefined, async () => { signal.abort(); });
  await assert.rejects(retry.generate({ ...request(), signal: signal.signal }), { name: 'CancelledError', attempts: 1, usage });
});

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

const outputOf = (text: string): ModelOutput => ({ text });

const pricing = new Map([['m', { inputPer1M: 1, outputPer1M: 1 }]]);

const entryOf = (
  model: string,
  output: ModelOutput | Error = outputOf(model),
  extra: Partial<RouterEntry> = {},
): RouterEntry => ({
  model,
  adapter: {
    name: model,
    generate: async () => {
      if (output instanceof Error) throw output;
      return output;
    },
  },
  ...extra,
});

const routerOf = (options: ConstructorParameters<typeof ModelRouter>[0]): ModelRouter =>
  new ModelRouter(options);

// ------------------------------- CostBudget -------------------------------

test('CostBudget：定价来源/兜底价/未定价与不可计量自报/缓存折抵', () => {
  const budget = new CostBudget(
    1,
    new Map([['model-a', { inputPer1M: 1, outputPer1M: 1, cachedInputPer1M: 0.5 }]]),
  );
  assert.equal(budget.priceSourceFor('model-a'), 'exact');
  assert.equal(budget.priceSourceFor('model-a-v2'), 'prefix');
  assert.equal(budget.priceSourceFor('other'), 'fallback');
  assert.equal(budget.priceFor('other').inputPer1M > 0, true);

  budget.record('model-a-v2', {
    promptTokens: 1_000_000,
    completionTokens: 0,
    totalTokens: 1_000_000,
    cachedPromptTokens: 400_000,
    cacheCreationPromptTokens: 100_000,
    cacheWritePromptTokens: 50_000,
  });
  assert.equal(budget.totalPromptTokens, 1_000_000);
  assert.equal(budget.totalCompletionTokens, 0);
  assert.equal(budget.cachedPromptTokens, 400_000);
  assert.equal(budget.savedUsd > 0, true);
  assert.deepEqual(budget.unpricedModels, []);
  assert.deepEqual(budget.unmeasuredModels, []);

  budget.record('unknown', {
    promptTokens: 10,
    completionTokens: 1,
    totalTokens: 11,
    cachedPromptTokens: Number.NaN,
    cacheCreationPromptTokens: -1,
  });
  assert.deepEqual(budget.unpricedModels, ['unknown']);
  assert.deepEqual(budget.unmeasuredModels, ['unknown']);
  assert.equal(Number.isFinite(budget.spentUsd), true);
});

test('CostBudget：软/硬阈值回调只触发一次；快照与剩余额度', () => {
  const events: string[] = [];
  const budget = new CostBudget(
    1,
    pricing,
    { inputPer1M: 1, outputPer1M: 1 },
    () => events.push('hard'),
    true,
    0.5,
    () => events.push('soft'),
  );
  budget.record('m', { promptTokens: 600_000, completionTokens: 0, totalTokens: 600_000 });
  assert.equal(budget.softExceeded, true);
  assert.equal(budget.exceeded, false);
  assert.equal(budget.degradeSuggested, true);
  assert.equal(budget.remainingUsd, 0.4);
  budget.record('m', { promptTokens: 500_000, completionTokens: 0, totalTokens: 500_000 });
  assert.equal(budget.exceeded, true);
  assert.equal(budget.degradeSuggested, false);
  budget.record('m', { promptTokens: 500_000, completionTokens: 0, totalTokens: 500_000 });
  assert.deepEqual(events, ['soft', 'hard']);
  const snapshot = budget.snapshot();
  assert.equal(snapshot.remainingUsd, 0);
  assert.equal(snapshot.softExceeded, true);
  assert.equal(snapshot.exceeded, true);
  assert.equal(snapshot.degradeSuggested, false);
  assert.equal(Number.isFinite(snapshot.savedUsd), true);

  const invalid = new CostBudget(1, pricing, undefined, undefined, true, 0);
  assert.equal(invalid.softRatio, 0.8);

  const softOnly = new CostBudget(1, pricing, undefined, undefined, false);
  softOnly.record('m', { promptTokens: 2_000_000, completionTokens: 2_000_000, totalTokens: 4_000_000 });
  assert.equal(softOnly.exceeded, true);
  assert.doesNotThrow(() => softOnly.ensureWithin('m'));
});

test('CostBudget.runMetered：阻断模式校验预占/非阻断直通/执行抛错仍释放预占', async () => {
  const budget = new CostBudget(1, pricing);
  const ok = await budget.runMetered('m', 10, 10, async () => 'ok');
  assert.equal(ok, 'ok');

  const free = new CostBudget(1, pricing, undefined, undefined, false);
  const passthrough = await free.runMetered('m', Number.NaN, undefined, async () => 'free');
  assert.equal(passthrough, 'free');

  await assert.rejects(
    () => budget.runMetered('m', Number.NaN, 10, async () => 'x'),
    BudgetExceededError,
  );
  await assert.rejects(
    () => budget.runMetered('m', -1, 10, async () => 'x'),
    BudgetExceededError,
  );
  await assert.rejects(
    () => budget.runMetered('m', 1, undefined, async () => 'x'),
    BudgetExceededError,
  );
  await assert.rejects(
    () => budget.runMetered('m', 1, 1.5, async () => 'x'),
    BudgetExceededError,
  );
  await assert.rejects(
    () => budget.runMetered('m', 1, 0, async () => 'x'),
    BudgetExceededError,
  );
  await assert.rejects(
    () => budget.runMetered('m', 1_000_000, 1_000_000, async () => 'x'),
    BudgetExceededError,
  );
  await assert.rejects(
    () =>
      budget.runMetered('m', 1, 1, async () => {
        throw new Error('execute failed');
      }),
    /execute failed/u,
  );
  const after = await budget.runMetered('m', 1, 1, async () => 'after');
  assert.equal(after, 'after');
});

test('CostBudgetDegradeAdapter：无预算恒 false；有预算透传读数', () => {
  const none = new CostBudgetDegradeAdapter(undefined);
  assert.equal(none.shouldDegrade, false);
  assert.equal(none.spentUsd, undefined);
  assert.equal(none.limitUsd, undefined);

  const budget = new CostBudget(2, pricing, undefined, undefined, true, 0.5);
  budget.record('m', { promptTokens: 1_200_000, completionTokens: 0, totalTokens: 1_200_000 });
  const adapter = new CostBudgetDegradeAdapter(budget);
  assert.equal(adapter.shouldDegrade, true);
  assert.equal(adapter.spentUsd, 1.2);
  assert.equal(adapter.limitUsd, 2);
});

// ------------------------------- BudgetedModel -------------------------------

test('BudgetedModel：usage 记账/缺省估算/流式回退/失败携带 usage 记账', async () => {
  const budget = new CostBudget(100, pricing);
  const usage: ModelUsage = { promptTokens: 10, completionTokens: 2, totalTokens: 12 };
  const model = new BudgetedModel(
    {
      name: 'm',
      generate: async () => ({ text: 'ok', usage }),
    },
    budget,
  );
  assert.equal(model.name, 'm');
  const generated = await model.generate(request());
  assert.deepEqual(generated.usage, usage);

  const estimated = await new BudgetedModel(
    { name: 'm', generate: async () => ({ text: 'estimated' }) },
    budget,
  ).generate(request());
  assert.equal(estimated.usage?.estimated, true);
  assert.equal(estimated.usage?.promptTokens !== undefined, true);

  const streamed = await new BudgetedModel(
    {
      name: 'm',
      generate: async () => ({ text: 'fallback' }),
      stream: async (_request, callbacks) => {
        callbacks.onText('stream');
        return { text: 'stream' };
      },
    },
    budget,
  ).stream(request(), { onText: () => undefined });
  assert.equal(streamed.text, 'stream');

  const fallback = await new BudgetedModel(
    { name: 'm', generate: async () => ({ text: 'fallback' }) },
    budget,
  ).stream(request(), { onText: () => undefined });
  assert.equal(fallback.text, 'fallback');

  await assert.rejects(
    () =>
      new BudgetedModel(
        {
          name: 'm',
          generate: async () => {
            throw new ModelCallError('failed', { retryable: false, usage });
          },
        },
        budget,
      ).generate(request()),
    ModelCallError,
  );

  const exceeded = new CostBudget(0.000001, pricing);
  const blocked = new BudgetedModel({ name: 'm', generate: async () => outputOf('never') }, exceeded);
  exceeded.record('m', { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 });
  await assert.rejects(() => blocked.generate(request()), BudgetExceededError);

  const toolCallsEstimate = await new BudgetedModel(
    {
      name: 'm',
      generate: async () => ({ toolCalls: [{ id: '1', name: 't', arguments: { a: 1 } }] }),
    },
    new CostBudget(10, pricing, undefined, undefined, false),
  ).generate(request());
  assert.equal(toolCallsEstimate.usage?.estimated, true);

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () =>
      new BudgetedModel(
        { name: 'm', generate: async () => outputOf('never') },
        new CostBudget(10, pricing, undefined, undefined, false),
      ).generate({ messages: [], tools: [], signal: aborted.signal }),
    (error: unknown) => (error as { name?: string }).name === 'AbortError',
  );
});

// ------------------------------- RetryingModel -------------------------------

const noopDelay = async (): Promise<void> => undefined;

test('RetryingModel.generate：重试后成功/Retry-After/耗尽包装/不可重试直抛', async () => {
  let attempts = 0;
  const flaky: ModelPort = {
    name: 'flaky',
    generate: async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new ModelCallError('rate', { status: 429, retryable: true, retryAfterMs: 10 });
      }
      return outputOf('ok');
    },
  };
  const delays: number[] = [];
  const retrying = new RetryingModel(
    flaky,
    { maxAttempts: 5, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 },
    async (ms) => {
      delays.push(ms);
    },
  );
  const output = await retrying.generate(request());
  assert.equal(output.text, 'ok');
  assert.equal(output.attempts, 3);
  assert.deepEqual(delays, [10, 10]);

  const always: ModelPort = {
    name: 'always',
    generate: async () => {
      throw new ModelCallError('still', {
        status: 503,
        retryable: true,
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      });
    },
  };
  await assert.rejects(
    () =>
      new RetryingModel(always, { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay)
        .generate(request()),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.retryable &&
      error.attemptsExhausted &&
      error.attempts === 2 &&
      error.usage?.totalTokens === 4,
  );

  const fatal: ModelPort = {
    name: 'fatal',
    generate: async () => {
      throw new ModelCallError('bad', { status: 400, retryable: false });
    },
  };
  await assert.rejects(
    () =>
      new RetryingModel(fatal, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay)
        .generate(request()),
    /bad/u,
  );

  const rawFatal: ModelPort = {
    name: 'raw',
    generate: async () => {
      throw new Error('plain failure');
    },
  };
  await assert.rejects(
    () =>
      new RetryingModel(rawFatal, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay)
        .generate(request()),
    /plain failure/u,
  );

  let realDelayAttempts = 0;
  const realDelayModel: ModelPort = {
    name: 'real-delay',
    generate: async () => {
      realDelayAttempts += 1;
      if (realDelayAttempts < 2) {
        throw new ModelCallError('retry', { status: 503, retryable: true });
      }
      return outputOf('ok');
    },
  };
  const realDelayed = await new RetryingModel(realDelayModel, {
    maxAttempts: 2,
    baseDelayMs: 1,
    maxDelayMs: 1,
    jitter: 0,
  }).generate(request());
  assert.equal(realDelayed.text, 'ok');
});

test('RetryingModel.stream：投递后冻结/允许重放/未投递重试/取消', async () => {
  let attempts = 0;
  const partial: ModelPort = {
    name: 'partial',
    generate: async () => outputOf('unused'),
    stream: async (_request, callbacks) => {
      attempts += 1;
      callbacks.onText('half');
      throw new Error('terminated');
    },
  };
  await assert.rejects(
    () =>
      new RetryingModel(partial, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay)
        .stream?.(request(), { onText: () => undefined }) ?? Promise.resolve(outputOf('')),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );
  assert.equal(attempts, 1);

  let replayAttempts = 0;
  const resets: number[] = [];
  const replayable: ModelPort = {
    name: 'replay',
    generate: async () => outputOf('unused'),
    stream: async (_request, callbacks) => {
      replayAttempts += 1;
      callbacks.onToolInput?.({ id: '1', name: 't', partialJson: '{}' });
      if (replayAttempts < 2) {
        throw new ModelCallError('transient', { status: 503, retryable: true });
      }
      return outputOf('ok');
    },
  };
  const replayed = await new RetryingModel(
    replayable,
    { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 },
    noopDelay,
  ).stream?.(request(), {
    onText: () => undefined,
    allowReplayAfterDelivery: true,
    onReset: (attempt) => resets.push(attempt),
  });
  assert.equal(replayed?.text, 'ok');
  assert.equal(replayAttempts, 2);
  assert.deepEqual(resets, [2]);

  let notDeliveredAttempts = 0;
  const flaky: ModelPort = {
    name: 'flaky',
    generate: async () => outputOf('unused'),
    stream: async () => {
      notDeliveredAttempts += 1;
      if (notDeliveredAttempts < 2) {
        throw new ModelCallError('503', { status: 503, retryable: true });
      }
      return outputOf('ok');
    },
  };
  const streamed = await new RetryingModel(
    flaky,
    { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 },
    noopDelay,
  ).stream?.(request(), { onText: () => undefined });
  assert.equal(streamed?.text, 'ok');
  assert.equal(notDeliveredAttempts, 2);

  const controller = new AbortController();
  controller.abort();
  const aborted: ModelPort = {
    name: 'aborted',
    generate: async () => outputOf('never'),
  };
  await assert.rejects(
    () => new RetryingModel(aborted).generate({ ...request(), signal: controller.signal }),
    (error: unknown) => (error as { name?: string }).name === 'AbortError',
  );

  let waitAttempts = 0;
  const waitController = new AbortController();
  const waiting: ModelPort = {
    name: 'waiting',
    generate: async () => {
      waitAttempts += 1;
      throw new ModelCallError('retry me', { status: 503, retryable: true });
    },
  };
  await assert.rejects(
    () =>
      new RetryingModel(
        waiting,
        { maxAttempts: 3, baseDelayMs: 20, maxDelayMs: 20, jitter: 0 },
        async () => {
          waitController.abort();
          await sleep(5);
        },
      ).generate({ ...request(), signal: waitController.signal }),
    (error: unknown) => (error as { name?: string }).name === 'AbortError',
  );
  assert.equal(waitAttempts, 1);

  const frozenModel: ModelPort = {
    name: 'frozen',
    generate: async () => outputOf('unused'),
    stream: async (_request, callbacks) => {
      callbacks.onText('partial');
      throw new ModelCallError('frozen stream', {
        status: 500,
        retryable: true,
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      });
    },
  };
  await assert.rejects(
    () =>
      new RetryingModel(frozenModel, { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay)
        .stream?.(request(), { onText: () => undefined }) ?? Promise.resolve(outputOf('')),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.retryable === false &&
      error.status === 500 &&
      error.usage?.totalTokens === 2,
  );

  await assert.rejects(
    () =>
      new RetryingModel(
        {
          name: 'exhausted',
          generate: async () => {
            throw new ModelCallError('already exhausted', {
              retryable: true,
              attemptsExhausted: true,
              attempts: 3,
            });
          },
        },
        { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 },
        noopDelay,
      ).generate(request()),
    (error: unknown) =>
      error instanceof ModelCallError && error.attemptsExhausted && error.attempts === 3,
  );
});

test('RetryingModel.isRetryable 与 maxElapsedMs 分支', () => {
  assert.equal(RetryingModel.isRetryable(new ModelCallError('r', { retryable: true })), true);
  assert.equal(
    RetryingModel.isRetryable(new ModelCallError('r', { retryable: true, attemptsExhausted: true })),
    false,
  );
  const abort = new Error('aborted');
  abort.name = 'AbortError';
  assert.equal(RetryingModel.isRetryable(abort), false);
  const timeout = new Error('timeout');
  timeout.name = 'TimeoutError';
  assert.equal(RetryingModel.isRetryable(timeout), false);
  assert.equal(RetryingModel.isRetryable({ retryable: true }), true);
  assert.equal(RetryingModel.isRetryable({ retryable: false }), false);
  assert.equal(RetryingModel.isRetryable({ status: 429 }), true);
  assert.equal(RetryingModel.isRetryable({ status: 408 }), true);
  assert.equal(RetryingModel.isRetryable({ status: 409 }), true);
  assert.equal(RetryingModel.isRetryable({ status: 500 }), true);
  assert.equal(RetryingModel.isRetryable({ status: 400 }), false);
  assert.equal(RetryingModel.isRetryable({ code: 'ECONNRESET' }), true);
  assert.equal(RetryingModel.isRetryable({ code: 'EPIPE' }), true);
  assert.equal(RetryingModel.isRetryable({ code: 'OTHER' }), false);
  assert.equal(RetryingModel.isRetryable(new Error('socket hang up')), true);
  assert.equal(RetryingModel.isRetryable(new Error('premature close')), true);
  assert.equal(RetryingModel.isRetryable('string'), false);

  const slow: ModelPort = {
    name: 'slow',
    generate: async () => {
      throw new ModelCallError('slow', { status: 503, retryable: true });
    },
  };
  const elapsed = new RetryingModel(
    slow,
    { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2, jitter: 0, maxElapsedMs: 1000 },
    noopDelay,
  );
  assert.equal(elapsed.name, 'slow');
});

// --------------------------- ModelAdapterRegistry ---------------------------

test('ModelAdapterRegistry：空 id/重复 id/查找/顺序与默认表构造', async () => {
  assert.throws(
    () =>
      new ModelAdapterRegistry([
        { id: ' ', create: () => ({ name: 'x', generate: async () => outputOf('x') }) },
      ]),
    /空 id/u,
  );
  assert.throws(
    () =>
      new ModelAdapterRegistry([
        { id: 'a', create: () => ({ name: 'a', generate: async () => outputOf('a') }) },
        { id: 'a', create: () => ({ name: 'a2', generate: async () => outputOf('a2') }) },
      ]),
    /重复 id/u,
  );
  const registry = new ModelAdapterRegistry([
    { id: 'a', create: () => ({ name: 'a', generate: async () => outputOf('a') }) },
    { id: 'b', create: () => ({ name: 'b', generate: async () => outputOf('b') }) },
  ]);
  assert.deepEqual(registry.ids(), ['a', 'b']);
  assert.equal(registry.get('a')?.create({ baseUrl: 'http://x', model: 'm' }).name, 'a');
  assert.equal(registry.get('missing'), undefined);

  const defaults = createModelAdapterRegistry();
  await KernelEnv.withSnapshot({ GEMINI_API_KEY: 'env-key' }, async () => {
    for (const id of defaults.ids()) {
      const spec = defaults.get(id);
      assert.ok(spec !== undefined);
      const model = spec.create({ baseUrl: 'http://x', model: 'm' });
      assert.equal(typeof model.name, 'string');
    }
  });

  assert.deepEqual(defaults.ids(), [
    'mock',
    'openai',
    'anthropic',
    'responses',
    'llamacpp',
    'gemini',
  ]);
  for (const id of defaults.ids()) {
    const spec = defaults.get(id);
    assert.ok(spec !== undefined);
    const model = spec.create({ baseUrl: 'http://x', model: 'm', apiKey: 'k' });
    assert.equal(typeof model.name, 'string');
  }
});

// ------------------------------- ModelRouter -------------------------------

test('ModelRouter：轮询/最低成本/任务/上下文/角色/UCB1 策略与理由', async () => {
  assert.throws(() => routerOf({ entries: [], strategy: 'round-robin' }), /至少一个 entry/u);

  const roundRobin = routerOf({
    strategy: 'round-robin',
    entries: [
      entryOf('a', { text: 'a', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }),
      entryOf('b'),
    ],
  });
  assert.equal(roundRobin.name, 'model-router');
  assert.equal((await roundRobin.generate(request())).text, 'a');
  assert.equal((await roundRobin.generate(request())).text, 'b');
  assert.equal(roundRobin.routeReason, '');

  const failingRoundRobin = routerOf({
    strategy: 'round-robin',
    entries: [
      {
        model: 'bad',
        adapter: {
          name: 'bad',
          generate: async () => {
            throw new Error('generate failed');
          },
        },
      },
    ],
  });
  await assert.rejects(() => failingRoundRobin.generate(request()), /generate failed/u);

  const leastCost = routerOf({
    strategy: 'least-cost',
    entries: [
      entryOf('a', outputOf('A'), { pricing: { inputPer1M: 10, outputPer1M: 10 } }),
      entryOf('b', outputOf('B'), { pricing: { inputPer1M: 1, outputPer1M: 1 } }),
    ],
  });
  assert.equal((await leastCost.generate(request())).text, 'A');
  leastCost.recordUsage('a', 1_000_000, 1_000_000);
  leastCost.recordUsage('missing', 1_000_000, 1_000_000);
  assert.equal((await leastCost.generate(request())).text, 'B');

  const unfixed = routerOf({
    strategy: 'least-cost',
    entries: [entryOf('a'), entryOf('b')],
  });
  assert.equal((await unfixed.generate(request())).text, 'a');
  assert.equal((await unfixed.generate(request())).text, 'b');

  const byTask = routerOf({
    strategy: 'by-task',
    entries: [entryOf('code'), entryOf('reason')],
  });
  assert.equal((await byTask.generate(request('写代码'))).text, 'code');
  assert.equal((await byTask.generate(request('分析原因'))).text, 'reason');
  assert.equal((await byTask.generate(request('普通'))).text, 'code');

  const byTaskField = routerOf({
    strategy: 'by-task',
    entries: [entryOf('code'), entryOf('reason')],
    taskField: 'user',
  });
  assert.equal(
    (
      await byTaskField.generate({
        messages: [
          { role: 'system', content: '分析' },
          { role: 'user', content: '写代码' },
        ],
        tools: [],
      })
    ).text,
    'code',
  );

  const singleTask = routerOf({ strategy: 'by-task', entries: [entryOf('only')] });
  await assert.rejects(() => singleTask.generate(request('分析')), /只配置了 1 个 entry/u);

  const byContext = routerOf({
    strategy: 'by-context',
    entries: [
      entryOf('large', outputOf('L'), { maxContextTokens: 1_000_000 }),
      entryOf('small', outputOf('S'), { maxContextTokens: 1000 }),
    ],
  });
  assert.equal((await byContext.generate(request('x'.repeat(400)))).text, 'S');
  assert.match(byContext.routeReason, /by-context estimated=/u);
  const noFit = routerOf({
    strategy: 'by-context',
    entries: [entryOf('a', outputOf('A'), { maxContextTokens: 1 })],
  });
  // R30：即使只有一个候选也必须遵守声明的窗口。
  await assert.rejects(noFit.generate(request('x'.repeat(400))), /无可用模型候选.*context/u);

  const byRole = routerOf({
    strategy: 'by-role',
    entries: [entryOf('executor'), entryOf('reviewer')],
    roles: { reviewer: 'reviewer' },
  });
  assert.equal((await byRole.generate({ ...request(), role: 'reviewer' })).text, 'reviewer');
  assert.match(byRole.routeReason, /chosen=reviewer/u);
  assert.equal((await byRole.generate({ ...request(), role: 'planner' })).text, 'executor');
  assert.match(byRole.routeReason, /fallback=executor/u);
  assert.equal((await byRole.generate(request())).text, 'executor');
  const unknownRole = routerOf({
    strategy: 'by-role',
    entries: [entryOf('a')],
    roles: { reviewer: 'missing' },
  });
  await assert.rejects(
    () => unknownRole.generate({ ...request(), role: 'reviewer' }),
    /映射到未知模型/u,
  );

  const ucb1 = routerOf({
    strategy: 'ucb1',
    entries: [entryOf('a'), entryOf('b')],
  });
  assert.equal((await ucb1.generate(request())).text !== undefined, true);
  assert.match(ucb1.routeReason, /ucb1 chosen=/u);
  const ucb1Fail = routerOf({
    strategy: 'ucb1',
    entries: [entryOf('bad', new Error('ucb1 failure'))],
  });
  await assert.rejects(() => ucb1Fail.generate(request()), /ucb1 failure/u);
});

test('ModelRouter：health-fallback 成功/非重试中止/取消/全失败/流式与记账', async () => {
  const ok = routerOf({
    strategy: 'health-fallback',
    entries: [
      entryOf('a', new ModelCallError('down', { status: 503, retryable: true })),
      entryOf('b', { text: 'b', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }),
    ],
  });
  assert.equal((await ok.generate(request())).text, 'b');

  let calls = 0;
  const nonRetryable = routerOf({
    strategy: 'health-fallback',
    entries: [
      {
        model: 'a',
        adapter: {
          name: 'a',
          generate: async () => {
            calls += 1;
            throw new ModelCallError('bad', { status: 400, retryable: false });
          },
        },
      },
      entryOf('b'),
    ],
  });
  await assert.rejects(() => nonRetryable.generate(request()), /bad/u);
  assert.equal(calls, 1);

  const statusNonRetryable = routerOf({
    strategy: 'health-fallback',
    entries: [
      {
        model: 'a',
        adapter: {
          name: 'a',
          generate: async () => {
            throw { status: 400 };
          },
        },
      },
      entryOf('b'),
    ],
  });
  await assert.rejects(() => statusNonRetryable.generate(request()));

  const aborted = new AbortController();
  aborted.abort();
  const cancelled = routerOf({
    strategy: 'health-fallback',
    entries: [entryOf('a')],
  });
  await assert.rejects(
    () => cancelled.generate({ ...request(), signal: aborted.signal }),
    { name: 'CancelledError', retryable: false, attempts: 0 },
  );

  const allFail = routerOf({
    strategy: 'health-fallback',
    entries: [
      entryOf('a', new ModelCallError('a-down', { status: 503, retryable: true })),
      entryOf('b', new ModelCallError('b-down', { status: 503, retryable: true })),
    ],
  });
  await assert.rejects(() => allFail.generate(request()), /b-down/u);

  const nonError = routerOf({
    strategy: 'health-fallback',
    entries: [
      {
        model: 'a',
        adapter: {
          name: 'a',
          generate: async () => {
            throw 'string failure';
          },
        },
      },
    ],
  });
  await assert.rejects(() => nonError.generate(request()), /均失败/u);

  const streamRouter = routerOf({
    strategy: 'round-robin',
    entries: [
      {
        model: 's',
        adapter: {
          name: 's',
          generate: async () => outputOf('unused'),
          stream: async (_request, callbacks) => {
            callbacks.onText('streamed');
            return { text: 'streamed', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
          },
        },
      },
    ],
  });
  const streamed = await streamRouter.stream(request(), { onText: () => undefined });
  assert.equal(streamed.text, 'streamed');
  streamRouter.recordUsage('s', 1, 1);

  const noStream = routerOf({ strategy: 'round-robin', entries: [entryOf('n')] });
  assert.throws(() => noStream.stream(request(), { onText: () => undefined }), /不支持 stream/u);

  const failingStream = routerOf({
    strategy: 'round-robin',
    entries: [
      {
        model: 'f',
        adapter: {
          name: 'f',
          generate: async () => outputOf('unused'),
          stream: async () => {
            throw new Error('stream failure');
          },
        },
      },
    ],
  });
  await assert.rejects(
    () => failingStream.stream(request(), { onText: () => undefined }),
    /stream failure/u,
  );
});

// ---------------------------- ModelCapabilityProbe ----------------------------

interface ProbeScript {
  readonly generate?: (index: number) => ModelOutput;
  readonly stream?: (callbacks: StreamCallbacks) => ModelOutput;
}

const probeModelOf = (script: ProbeScript): ModelPort => {
  let index = 0;
  const base: ModelPort = {
    name: 'probe-model',
    generate: async () => {
      index += 1;
      return script.generate?.(index) ?? outputOf('ok');
    },
  };
  if (script.stream === undefined) return base;
  return {
    ...base,
    stream: async (_request, callbacks) => script.stream?.(callbacks) ?? outputOf('unused'),
  };
};

test('ModelCapabilityProbe：全通过并渲染 JSON/表格', async () => {
  const model = probeModelOf({
    generate: (index) => {
      if (index === 2) {
        return { toolCalls: [{ id: '1', name: 'get_weather', arguments: {} }] };
      }
      if (index === 3) {
        return {
          toolCalls: [
            { id: '1', name: 'get_time', arguments: {} },
            { id: '2', name: 'get_date', arguments: {} },
          ],
        };
      }
      if (index === 4) return { text: '```json\n{"a":1}\n```' };
      return outputOf('ok');
    },
    stream: (callbacks) => {
      callbacks.onText('streamed');
      return outputOf('streamed');
    },
  });
  const card = await ModelCapabilityProbe.run(model);
  assert.equal(card.ok, true);
  assert.equal(card.model, 'probe-model');
  assert.equal(card.probes.length, 6);
  assert.equal(card.probes.every((probe) => probe.status === 'pass'), true);
  assert.match(ModelCapabilityProbe.render(card, true), /"ok":true/u);
  const text = ModelCapabilityProbe.render(card, false);
  assert.match(text, /probe-model/u);
  assert.match(text, /无阻断项/u);
});

test('ModelCapabilityProbe：行为不符 fail / 异常 error / 无流式 unsupported / 非 Error 异常', async () => {
  const failing = probeModelOf({
    generate: () => ({}),
    stream: () => ({}),
  });
  const failCard = await ModelCapabilityProbe.run(failing);
  assert.equal(failCard.ok, false);
  assert.equal(failCard.probes.every((probe) => probe.status === 'fail'), true);
  assert.match(ModelCapabilityProbe.render(failCard, false), /存在 fail\/error/u);

  const erroring = probeModelOf({
    generate: () => {
      throw new Error('probe generate failed');
    },
    stream: () => {
      throw 'stream string failure';
    },
  });
  const errorCard = await ModelCapabilityProbe.run(erroring);
  assert.equal(errorCard.probes.every((probe) => probe.status === 'error'), true);
  assert.match(ModelCapabilityProbe.render(errorCard, false), /probe generate failed/u);

  const unsupported = probeModelOf({});
  const unsupportedCard = await ModelCapabilityProbe.run(unsupported);
  const streaming = unsupportedCard.probes.find((probe) => probe.id === 'streaming');
  assert.equal(streaming?.status, 'unsupported');
  assert.match(ModelCapabilityProbe.render(unsupportedCard, false), /未实现 stream/u);
});

test('RetryingModel：计算退避期间收到取消，未挂起的等待器也不会触发第二次调用', async () => {
  const controller = new AbortController();
  const generate = vi.fn().mockRejectedValue(new ModelCallError('retry', { retryable: true }));
  const model = new RetryingModel({ name: 'cancelled', generate }, undefined, {
    random: () => { controller.abort(); return 0.5; },
    delay: async () => {},
  });
  await assert.rejects(model.generate({ ...request(), signal: controller.signal }), { name: 'AbortError' });
  assert.equal(generate.mock.calls.length, 1);
});

test('RetryingModel：等待器和抖动源按包装器隔离', async () => {
  const run = async (random: number): Promise<number[]> => {
    const delays: number[] = [];
    const generate = vi.fn().mockRejectedValueOnce(new ModelCallError('retry', { retryable: true }))
      .mockResolvedValueOnce(outputOf('ok'));
    const model = new RetryingModel({ name: 'local', generate }, {
      maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 200, jitter: 0.5,
    }, { delay: async (ms) => { delays.push(ms); }, random: () => random });
    assert.equal((await model.generate(request())).text, 'ok');
    return delays;
  };
  assert.deepEqual(await Promise.all([run(0.25), run(0.75)]), [[75], [125]]);
});
