import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AttestKernel } from '../../src/index.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { CancelledError } from '../../src/foundation/cancelledError.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { BudgetExceededError, type ModelOutput, type ModelRequest, type ModelUsage } from '../../src/contracts/ports/model/model.ts';
import type { RouterEntry } from '../../src/contracts/ports/model/routerEntry.ts';
import { TokenEstimator } from '../../src/foundation/tokenEstimator.ts';
import { GeminiModel } from '../../src/kernel/adapters/model/geminiModel.ts';
import { RoutePricing } from '../../src/kernel/adapters/model/routePricing.ts';
import { BudgetedModel } from '../../src/kernel/adapters/model/budgetedModel.ts';
import { CostBudget } from '../../src/kernel/adapters/model/costBudget.ts';
import { ModelRouter } from '../../src/kernel/adapters/model/modelRouter.ts';
import { RetryingModel } from '../../src/kernel/adapters/model/retryingModel.ts';
import { Ucb1Bandit } from '../../src/kernel/adapters/model/ucb1Bandit.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { ConfigBuilder } from '../../src/kernel/config/configBuilder.ts';
import { ConfigValidation } from '../../src/kernel/config/configError/configValidation.ts';

const input: ModelRequest = { messages: [{ role: 'user', content: 'hello' }], tools: [], maxOutputTokens: 10 };
const withTools = { ...input, tools: [{ name: 'read', description: 'read data', parameters: {} }] };
const usage = (completionTokens: number): ModelUsage => ({ promptTokens: 0, completionTokens, totalTokens: completionTokens });
const priced = { inputPer1M: 0, outputPer1M: 1_000_000 };
const fail = async (): Promise<never> => { throw new ModelCallError('down', { retryable: true }); };
const candidate = (model: string, seen: string[], extra: Partial<RouterEntry> = {}): RouterEntry => ({
  model, adapter: { name: model, generate: async () => { seen.push(model); return { text: model }; } }, ...extra,
});

test('Gemini 经预算装饰仍按真实型号定价，派发前请求错误不挂账，额外令牌允许结算', async () => {
  const model = 'gemini-2.5-pro';
  const budget = new CostBudget(100, RoutePricing.mergeRoutePricing());
  const adapter = new BudgetedModel(new GeminiModel({
    apiKey: 'offline', model, baseUrl: 'https://example.invalid/v1beta', timeoutMs: 0,
  }), budget, 10);
  assert.equal(adapter.priceSource, 'exact');
  await assert.rejects(adapter.generate({ tools: [], messages: [], maxOutputTokens: 10 }), { code: 'INVALID_ARGUMENT' });
  assert.equal(budget.snapshot().remainingUsd, 100);
  budget.observe(model, { promptTokens: 4, completionTokens: 2, totalTokens: 7 }, 1);
  assert.ok(budget.snapshot().spentUsd > 0);
  assert.equal(budget.snapshot().pendingUsage?.length ?? 0, 0);
  assert.doesNotThrow(() => budget.ensureWithin('different'));
});

test('Gemini 路由资源名匹配实际计费型号，保留显式资源名定价', async () => {
  const original = globalThis.fetch;
  const model = 'models/gemini-2.5-pro';
  const builder = new ConfigBuilder();
  const route = { strategy: 'round-robin' as const, entries: [
    { adapter: 'gemini' as const, model, apiKey: 'offline', baseUrl: 'https://example.invalid/v1beta' },
  ] };
  globalThis.fetch = async () => Response.json({
    candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
  });
  try {
    for (const custom of [undefined, { [model]: priced }]) {
      const budget = new CostBudget(100, RoutePricing.mergeRoutePricing(custom));
      const router = builder.buildRouter(route, undefined, undefined, budget);
      assert.equal((await router.generate(input)).text, 'ok');
      const reference = new CostBudget(100, RoutePricing.mergeRoutePricing(custom));
      reference.record(custom ? model : 'gemini-2.5-pro', { promptTokens: 4, completionTokens: 2, totalTokens: 6 });
      assert.equal(budget.snapshot().spentUsd, reference.snapshot().spentUsd);
      const direct = new CostBudget(100, RoutePricing.mergeRoutePricing(custom));
      const reviewer = new BudgetedModel(new GeminiModel(route.entries[0]!), direct);
      await reviewer.generate(input);
      assert.equal(direct.snapshot().spentUsd, reference.snapshot().spentUsd);
      assert.equal(direct.snapshot().pendingUsage?.length ?? 0, 0);
      assert.equal(budget.snapshot().pendingUsage?.length ?? 0, 0);
      assert.doesNotThrow(() => budget.ensureWithin(model));
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('非法模型请求头在派发前被拒绝，不泄露凭据、不挂账，实际传输错误仍挂账', async () => {
  const original = globalThis.fetch;
  const budget = new CostBudget(100, RoutePricing.mergeRoutePricing());
  const model = (apiKey: string) => new BudgetedModel(new GeminiModel({
    apiKey, model: 'gemini-2.5-pro', baseUrl: 'https://example.invalid/v1beta', timeoutMs: 0,
  }), budget, 10);
  let sent = 0;
  globalThis.fetch = async () => { sent++; throw new TypeError('network unavailable'); };
  try {
    for (const credential of ['bad-测试', 'bad-\nkey']) {
      await assert.rejects(model(credential).generate(input), {
        code: 'INVALID_ARGUMENT', attempts: 0, message: '模型请求头无效',
      });
    }
    assert.equal(sent, 0);
    assert.equal(budget.snapshot().remainingUsd, 100);
    assert.equal(budget.snapshot().pendingUsage?.length ?? 0, 0);
    await assert.rejects(model('offline').generate(input), /network unavailable/u);
    assert.equal(sent, 1);
    assert.equal(budget.snapshot().pendingUsage?.length, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('R30-1：失败后跳过未证实能力，工具及格式和输出上限共同参与窗口判定', async () => {
  const seen: string[] = [];
  const request: ModelRequest = { ...withTools, responseFormat: { kind: 'json-schema', name: 'answer', schema: { type: 'object' } } };
  const threshold = new TokenEstimator().reserveInput(request) + 10;
  const capabilities = ['tools', 'json-schema'] as const;
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [
    candidate('A', seen, { capabilities, adapter: { name: 'A', generate: async () => { seen.push('A'); return fail(); } } }),
    candidate('B', seen), candidate('B2', seen, { capabilities: ['tools'] }),
    candidate('C', seen, { capabilities, maxContextTokens: threshold - 1 }),
    candidate('D', seen, { capabilities, maxContextTokens: threshold }),
  ] });
  assert.equal((await router.generate(request)).attempts, 2);
  assert.deepEqual(seen, ['A', 'D']);
  assert.match(router.routeReason, /1:unknown-tools.*2:unsupported-json-schema.*3:context.*0:failed.*selected=4/u);
  assert.ok(!router.routeReason.includes('answer'));
  const empty = new ModelRouter({ strategy: 'health-fallback', entries: [
    candidate('B', seen), candidate('C', seen, { capabilities, maxContextTokens: threshold - 1 }),
  ] });
  await assert.rejects(empty.generate(request), { code: ErrorCode.NOT_SUPPORTED });
  await assert.rejects(empty.generate({ ...request, maxOutputTokens: 0 }), { code: ErrorCode.INVALID_ARGUMENT });
  assert.deepEqual(seen, ['A', 'D']);
});

test('R30-1：路由按原下标选择，角色约束不可被能力过滤绕过', async () => {
  const seen: string[] = [];
  const entries = [candidate('bad', seen), candidate('ok', seen, { capabilities: ['tools'] })];
  for (const strategy of ['round-robin', 'ucb1', 'by-context', 'by-task', 'by-role', 'least-cost'] as const) {
    const router = new ModelRouter({ strategy, entries });
    for (const text of ['code', '分析', 'plain']) {
      const result = await router.generate({ ...withTools, messages: [{ role: 'user', content: text }] });
      assert.equal(result.text, 'ok');
    }
  }
  assert.deepEqual(seen, Array<string>(18).fill('ok'));
  const router = new ModelRouter({ strategy: 'by-role', entries, roles: { executor: 'bad' } });
  await assert.rejects(router.generate({ ...withTools, role: 'executor' }), { code: ErrorCode.NOT_SUPPORTED });
  const bandit = new Ucb1Bandit(1);
  assert.throws(() => bandit.select(new Set()), { code: ErrorCode.NOT_SUPPORTED });
  const noReasoner = new ModelRouter({ strategy: 'by-task', entries: [entries[1]!, entries[0]!] });
  assert.equal((await noReasoner.generate({ ...withTools, messages: [{ role: 'user', content: '分析' }] })).text, 'ok');
  const rotating = new ModelRouter({ strategy: 'round-robin', entries: [entries[1]!, entries[0]!] });
  await rotating.generate(input);
  assert.equal((await rotating.generate(withTools)).text, 'ok');
});

test('R30-1：图片、附件、历史工具对和流式底层能力独立核验', async () => {
  const seen: string[] = [];
  const adapter = new BudgetedModel(candidate('plain', seen).adapter, new CostBudget(10, new Map()));
  const candidates = [{ model: 'plain', adapter }];
  const router = new ModelRouter({ strategy: 'by-context', entries: candidates });
  const message = { role: 'user', content: '' } as const;
  await assert.rejects(router.generate({ ...input, messages: [{ ...message, images: [{ url: 'file:///demo' }] }] }), /unknown-images/u);
  await assert.rejects(router.generate({ ...input, messages: [{ ...message, files: [{ name: 'a', mediaType: 'text/plain' }] }] }), /unknown-files/u);
  await assert.rejects(router.generate({ ...input, messages: [{ role: 'tool', content: 'x' }] }), /unknown-tools/u);
  await assert.rejects(router.generate({ ...input, responseFormat: { kind: 'json-object' } }), /unknown-json-object/u);
  assert.throws(() => router.stream(input, { onText: () => {} }), /不支持 stream/u);
  assert.deepEqual(seen, []);
  assert.equal((await router.generate(input)).text, 'plain');
  const low = new ModelRouter({ strategy: 'round-robin', entries: [{ ...candidates[0]!, maxContextTokens: 100 }] });
  await assert.rejects(low.generate({ messages: [], tools: [] }), /context/u);
});

test('R30-1：文件验证和实际装配使用相同的路由能力', async () => {
  for (const capabilities of [['tools', 'tools'], ['not-real'], 'tools']) {
    const modelRouter = { strategy: 'round-robin', entries: [{ model: 'mock', capabilities }] };
    assert.throws(() => ConfigValidation.validateConfig({ modelRouter } as Parameters<typeof ConfigValidation.validateConfig>[0]), /modelRouter/u);
  }
  const config = ConfigFactory.build({
    workspaceRoot: process.cwd(), maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'unused', generate: fail }, modelRouter: {
      strategy: 'round-robin', entries: [{ model: 'mock', adapter: 'mock', capabilities: ['tools'] }],
    },
  });
  await config.model.generate(withTools);
  await assert.rejects(config.model.generate({ ...input, responseFormat: { kind: 'json-object' } }), /unsupported-json-object/u);
  assert.equal(config.budgetDegrade?.billing, undefined);
});

test('R30-2：失败花费 35，另有 20 在途，备用模型需 45 可派发，46 拒绝', async () => {
  for (const amount of [45, 46]) {
    const rate = { ...priced, outputPer1M: amount * 100_000 };
    const budget = new CostBudget(100, new Map([['A', priced], ['B', rate]]));
    const held = Promise.withResolvers<void>();
    const inflight = budget.runMetered('A', 0, 20, () => held.promise);
    let calls = 0;
    const router = new ModelRouter({ strategy: 'health-fallback', entries: [
      { model: 'A', adapter: new BudgetedModel({ name: 'A', generate: async () => {
        throw new ModelCallError('partial', { retryable: true, usage: usage(35) });
      } }, budget) },
      { model: 'B', adapter: new BudgetedModel({ name: 'B', generate: async () => {
        calls += 1;
        return { usage: usage(10) };
      } }, budget) },
    ] });
    try {
      if (amount === 45) {
        const result = await router.generate(input);
        assert.equal(result.attempts, 2);
        assert.equal(result.usage?.completionTokens, 45);
        assert.equal(calls, 1);
        assert.equal(budget.spentUsd, 80);
        assert.equal(budget.remainingUsd, 0);
      } else {
        const retry = new RetryingModel(router, undefined, async () => {});
        await assert.rejects(retry.generate(input), {
          code: ErrorCode.BUDGET_EXCEEDED, attempts: 1, usage: usage(35), retryable: false, model: 'B',
        });
        assert.equal(calls, 0);
        assert.equal(budget.spentUsd, 35);
        assert.equal(budget.remainingUsd, 45);
      }
    } finally { held.resolve(); await inflight; }
  }
});

test('R30-3：可信单价和显式上限保留未决费用，同一尝试只核对一次', async () => {
  const budget = new CostBudget(20, new Map([['A', priced]]));
  const adapter = new BudgetedModel({ name: 'A', generate: fail }, budget);
  await assert.rejects(adapter.generate(input), /down/u);
  const claim = budget.snapshot().pendingUsage![0]!;
  assert.equal(claim.reservedUsd, 10);
  assert.equal(claim.priceSource, 'exact');
  assert.equal(budget.remainingUsd, 10);
  await assert.rejects(adapter.generate({ ...input, maxOutputTokens: 11 }), BudgetExceededError);
  assert.equal(budget.reconcileUsage('wrong', usage(5)), false);
  assert.equal(budget.reconcileUsage(claim.attemptId, usage(5), 0), false);
  for (const invalid of [{ ...usage(3), estimated: true }, usage(-1), usage(NaN), { ...usage(2), totalTokens: 0 }]) {
    assert.equal(budget.reconcileUsage(claim.attemptId, invalid), false);
  }
  assert.equal(budget.reconcileUsage(claim.attemptId, usage(5)), true);
  assert.equal(budget.reconcileUsage(claim.attemptId, usage(5)), false);
  assert.equal(budget.spentUsd, 5);
  assert.equal(budget.remainingUsd, 15);
  assert.equal(budget.snapshot().pendingUsage, undefined);
});

test('R30-3：待核对队列满后暂停调用，取消不释放已派发的账单，迟到超支真实记账', async () => {
  let executions = 0;
  const pending = Promise.withResolvers<ModelOutput>();
  const config = ConfigFactory.build({
    workspaceRoot: process.cwd(), maxSteps: 1, storage: new MemoryStorage(), modelRetryMaxAttempts: 1,
    model: { name: 'A', generate: async () => { executions += 1; return pending.promise; } },
    costBudgetOnExceed: { mode: 'fail', pendingLimit: 1 }, costBudgetUsd: 100, routePricing: { A: priced },
  });
  const controller = new AbortController();
  const first = config.model.generate({ ...input, signal: controller.signal });
  await assert.rejects(config.model.generate(input), BudgetExceededError);
  controller.abort();
  pending.reject(new DOMException('abort', 'AbortError'));
  await assert.rejects(first);
  const host = config.budgetDegrade!.billing!;
  const claim = host.snapshot().pendingUsage![0]!;
  await assert.rejects(config.model.generate(input), BudgetExceededError);
  assert.equal(executions, 1);
  assert.equal(host.reconcileUsage(claim.attemptId, usage(105)), true);
  assert.equal(host.snapshot().spentUsd, 105);
  assert.equal(host.snapshot().exceeded, true);
  assert.equal(host.snapshot().remainingUsd, 0);
  await assert.rejects(config.model.generate(input), BudgetExceededError);
});

test('R30-3：硬预算显式传入缺省上限，缺价格时只有实际账单与用量都收到才解锁', async () => {
  const noCap = { messages: input.messages, tools: [] };
  const config = ConfigFactory.build({
    workspaceRoot: process.cwd(), maxSteps: 1, storage: new MemoryStorage(), model: { name: 'A', generate: fail },
    costBudgetUsd: 10_000, routePricing: { A: priced }, modelRetryMaxAttempts: 1,
  });
  const host = config.budgetDegrade!.billing!;
  await assert.rejects(config.model.generate(noCap), /down/u);
  const [claim] = host.snapshot().pendingUsage!;
  assert.equal(claim?.reservedUsd, BudgetedModel.DEFAULT_OUTPUT_TOKEN_CAP);
  assert.equal(host.snapshot().remainingUsd, 10_000 - BudgetedModel.DEFAULT_OUTPUT_TOKEN_CAP);
  assert.equal(host.reconcileUsage(claim!.attemptId, usage(3)), true);
  assert.equal(host.snapshot().spentUsd, 3);
  const unknown = new CostBudget(1, new Map());
  const output = new BudgetedModel({ name: 'x', generate: fail }, unknown);
  await assert.rejects(output.generate(input), /down/u);
  const unpriced = unknown.snapshot().pendingUsage![0]!;
  assert.equal(unpriced.reservedUsd, null);
  assert.equal(unknown.remainingUsd, 0);
  await assert.rejects(output.generate(input), BudgetExceededError);
  for (const amount of [undefined, -1, NaN, Infinity]) {
    assert.equal(unknown.reconcileUsage(unpriced.attemptId, usage(3), amount), false);
  }
  assert.equal(unknown.reconcileUsage(unpriced.attemptId, usage(3), 0.25), true);
  assert.equal(unknown.remainingUsd, 0.75);
  const pricedLater = new BudgetedModel({ name: 'Y', generate: async () => ({ usage: usage(2) }) }, unknown);
  await pricedLater.generate(input);
  await assert.rejects(pricedLater.generate(input), BudgetExceededError);
  const actual = unknown.snapshot().pendingUsage![0]!;
  assert.equal(unknown.reconcileUsage(actual.attemptId, usage(2)), false);
  assert.equal(unknown.reconcileUsage(actual.attemptId, usage(2), 0.25), true);
  assert.equal(unknown.spentUsd, 0.5);
  const soft = new CostBudget(1, new Map(), undefined, undefined, false);
  await assert.rejects(new BudgetedModel({ name: 'x', generate: fail }, soft).generate(input), /down/u);
  assert.deepEqual(soft.snapshot().unmeasuredModels, ['x']);
  assert.deepEqual(soft.snapshot().unpricedModels, ['x']);
  assert.equal(soft.remainingUsd, 1);
  const unsent = new BudgetedModel({ name: 'x', generate: async () => {
    throw new ModelCallError('preflight', { retryable: false, attempts: 0 });
  } }, soft);
  await assert.rejects(unsent.generate(input), /preflight/u);
});

test('R30-3：流式及回退到普通请求的调用都受同一上限约束，软预算不改写请求', async () => {
  const original = Object.freeze({ messages: input.messages, tools: input.tools });
  const seen: (number | undefined)[] = [];
  const generate = async (request: ModelRequest): Promise<ModelOutput> => {
    seen.push(request.maxOutputTokens);
    return { usage: usage(3) };
  };
  for (const blocking of [true, false]) {
    const budget = new CostBudget(100, new Map([['A', priced]]), undefined, undefined, blocking);
    await new BudgetedModel({ name: 'A', generate, stream: generate }, budget, 5)
      .stream(original, { onText: () => {} });
    await new BudgetedModel({ name: 'A', generate }, budget, 7)
      .stream(original, { onText: () => {} });
  }
  assert.deepEqual(seen, [5, 7, undefined, undefined]);
});

test('R30-3：缺失成功用量先估算，补报后只计实际缓存与费用', async () => {
  const budget = new CostBudget(100, new Map([['x', { ...priced, inputPer1M: 100_000, cachedInputPer1M: 0 }]]));
  const output = await new BudgetedModel({ name: 'x', generate: async () => ({ text: 'hi' }) }, budget).generate(input);
  assert.equal(output.usage?.estimated, true);
  const [pending] = budget.snapshot().pendingUsage!;
  assert.equal(budget.reconcileUsage(pending!.attemptId, {
    promptTokens: 20, completionTokens: 4, totalTokens: 24, cachedPromptTokens: 10,
  }), true);
  assert.equal(budget.spentUsd, 5);
  assert.equal(budget.cachedPromptTokens, 10);
  assert.equal(budget.totalCompletionTokens, 4);
  assert.equal(budget.totalPromptTokens, 20);
});

test('R30-3：公开模型和宿主诊断与正在运行的账本共享余额，核对后同步恢复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'model-billing-'));
  const kernel = await AttestKernel.create({
    workspaceRoot: root, storage: new MemoryStorage(), receipts: false, workbench: false,
    model: { name: 'A', generate: fail },
    config: { costBudgetUsd: 100, modelRetryMaxAttempts: 1, routePricing: { A: priced } },
  });
  try {
    const snapshot = () => kernel.diagnostics().sections.find(section => section.name === 'budget')!.detail;
    assert.equal(kernel.model, kernel.config.model);
    await assert.rejects(kernel.model.generate(input), /down/u);
    assert.deepEqual(snapshot(), { limitUsd: 100, spentUsd: 0, remainingUsd: 90, exceeded: false });
    const billing = kernel.config.budgetDegrade!.billing!;
    assert.ok(billing.reconcileUsage(billing.snapshot().pendingUsage![0]!.attemptId, usage(4)));
    assert.deepEqual(snapshot(), { limitUsd: 100, spentUsd: 4, remainingUsd: 96, exceeded: false });
  } finally {
    await kernel.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('R30 显式备用模型按请求验证工具与窗口，和主模型共用账本', async () => {
  let backups = 0;
  const threshold = new TokenEstimator().reserveInput(withTools) + 10;
  const setup = (capabilities: readonly 'tools'[], maxContextTokens: number) => ConfigFactory.build({
    workspaceRoot: process.cwd(), storage: new MemoryStorage(), maxSteps: 1, modelRetry: false,
    costBudgetUsd: 15, routePricing: { A: priced, B: priced },
    model: { name: 'A', generate: async () => ({ usage: usage(6) }) },
    fallbackModel: { name: 'B', capabilities, maxContextTokens, generate: async () => {
      backups++;
      return { usage: usage(2) };
    } },
  });
  assert.throws(() => setup(['tools', 'tools'], threshold), { code: ErrorCode.CONFIG_ERROR });
  assert.throws(() => setup(['tools'], 0), { code: ErrorCode.CONFIG_ERROR });
  await assert.rejects(setup([], threshold).fallbackModel!.generate(withTools), { code: ErrorCode.NOT_SUPPORTED });
  await assert.rejects(setup(['tools'], threshold - 1).fallbackModel!.generate(withTools), { code: ErrorCode.NOT_SUPPORTED });
  const config = setup(['tools'], threshold);
  assert.equal(config.fallbackModel!.stream, undefined);
  await config.model.generate(input);
  await assert.rejects(config.fallbackModel!.generate(withTools), BudgetExceededError);
  assert.equal(backups, 0);
  await config.fallbackModel!.generate({ ...withTools, maxOutputTokens: 9 });
  assert.equal(config.budgetDegrade!.billing!.snapshot().spentUsd, 8);
  assert.equal(backups, 1);
});

test('R30 重试预占被本地阻断，已发生的用量和物理次数不能丢失', async () => {
  const budget = new CostBudget(15, new Map([['A', priced]]));
  let calls = 0;
  const provider = new BudgetedModel({ name: 'A', generate: async () => {
    calls++;
    throw new ModelCallError('overload', { status: 503, retryable: true, usage: usage(6) });
  } }, budget);
  const retry = new RetryingModel(provider, undefined, async () => {});
  await assert.rejects(retry.generate(input), {
    code: ErrorCode.BUDGET_EXCEEDED, retryable: false, attempts: 1, usage: usage(6), model: 'A',
  });
  assert.equal(calls, 1);
  assert.equal(budget.spentUsd, 6);
});

test('R30-4：增量投递后路由和外层重试均冻结，避免二次派发', async () => {
  let calls = 0;
  const adapter = { name: 'A', generate: fail, stream: async (_: ModelRequest, cb: { onText: (text: string) => void }): Promise<ModelOutput> => {
    calls += 1;
    cb.onText('partial');
    throw new ModelCallError('interrupted', { status: 503, retryable: true, usage: usage(2) });
  } };
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [{ model: 'A', adapter }, { model: 'B', adapter }] });
  const retry = new RetryingModel(router, undefined, async () => {});
  await assert.rejects(retry.stream!(input, { onText: () => {}, allowReplayAfterDelivery: true }),
    { retryable: false, attempts: 1, status: 503, usage: usage(2) });
  assert.equal(calls, 1);
});

test.each(['generate', 'stream'] as const)('R30：%s 收到适配器取消后停止派发，保留前次用量', async method => {
  const seen: string[] = [];
  const entries = ['A', 'B', 'C'].map(model => {
    const invoke = async () => {
      seen.push(model);
      if (model === 'A') throw new ModelCallError('busy', { retryable: true, usage: usage(3) });
      if (model === 'B') throw new CancelledError('user');
      return { text: 'unexpected' };
    };
    return { model, adapter: { name: model, generate: invoke, stream: invoke } };
  });
  const router = new ModelRouter({ strategy: 'health-fallback', entries });
  const model = new RetryingModel(router, undefined, async () => {});
  await assert.rejects(method === 'generate' ? model.generate(input) : model.stream!(input, { onText: () => {} }),
    { name: 'CancelledError', retryable: false, attempts: 2, usage: usage(3) });
  assert.deepEqual(seen, ['A', 'B']);
});

test('R30：显式拒绝和禁止重试的错误不得换模型重发', async () => {
  for (const failure of [
    new AttestError(ErrorCode.PERMISSION_DENIED, 'denied'), new AttestError(ErrorCode.EGRESS_BLOCKED, 'blocked'),
    Object.assign(new Error('refused'), { retryable: false, status: 503 }), new DOMException('aborted', 'AbortError'),
  ]) {
    const seen: string[] = [];
    const router = new ModelRouter({ strategy: 'health-fallback', entries: [
      { model: 'A', adapter: { name: 'A', generate: async () => { throw failure; } } }, candidate('B', seen),
    ] });
    await assert.rejects(router.generate(input), failure instanceof AttestError ? { code: failure.code } : { cause: failure, retryable: false });
    assert.deepEqual(seen, []);
  }
});

test('R30：重试中由适配器取消也要结算前次用量', async () => {
  let attempts = 0;
  const retry = new RetryingModel({ name: 'A', generate: async () => {
    if (++attempts === 1) throw new ModelCallError('busy', { retryable: true, usage: usage(4) });
    throw new CancelledError('user');
  } }, undefined, async () => {});
  await assert.rejects(retry.generate(input), {
    name: 'CancelledError', attempts: 2, usage: usage(4), retryable: false,
  });
  assert.equal(attempts, 2);
});
