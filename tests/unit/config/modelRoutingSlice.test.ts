import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'vitest';

import { ErrorCode } from '../../../src/contracts/errors/attestError.ts';
import type { AttestConfig } from '../../../src/contracts/ports/config/attestConfig.ts';
import { ENV } from '../../../src/contracts/ports/config/envName.ts';
import { REASONING_EFFORTS } from '../../../src/contracts/ports/model/reasoningEffort.ts';
import { MemoryStorage } from '../../../src/kernel/adapters/storage/memoryStorage.ts';
import { ConfigSnapshotComposer } from '../../../src/kernel/composition/configSnapshotComposer.ts';
import { BudgetModelAssembler } from '../../../src/kernel/config/budgetModelAssembler.ts';
import { ConfigFileCodec } from '../../../src/kernel/config/configFileCodec.ts';
import { ConfigValidation } from '../../../src/kernel/config/configError/configValidation.ts';

const host = (): AttestConfig => ({
  workspaceRoot: tmpdir(), maxSteps: 1, storage: new MemoryStorage(),
  model: { name: 'routing-test', generate: async () => ({ text: 'ok' }) },
});
const router = { strategy: 'by-role', entries: [{ model: 'm', adapter: 'mock' }] } as const;
const price = { inputPer1M: 0, outputPer1M: 2, cachedInputPer1M: 0, cacheWriteInputPer1M: 1 };

test('模型路由只投影显式配置，快照隔离调用方的嵌套修改且启动摘要不带密钥', () => {
  const defaults = ConfigSnapshotComposer.compose(host(), {});
  assert.deepEqual(defaults.startup.slices?.modelRouting, {});
  for (const key of ['reasoning', 'modelRouter', 'routePricing']) {
    assert.equal(Object.hasOwn(defaults.legacy, key), false);
  }
  const entry = { model: 'm', apiKey: 'secret-for-test', pricing: { inputPer1k: 1, outputPer1k: 2 } };
  const modelRouter = { ...router, entries: [entry], roles: { main: 'm' } };
  const routePricing = { m: { ...price } };
  const result = ConfigSnapshotComposer.compose({ ...host(), reasoning: 'high', modelRouter, routePricing }, {});
  assert.deepEqual(result.startup.slices?.modelRouting, { reasoning: 'high', modelRouter, routePricing });
  assert.doesNotMatch(JSON.stringify(result.startup), /secret-for-test/);
  entry.pricing.inputPer1k = 42;
  modelRouter.roles.main = 'other';
  routePricing.m.inputPer1M = 42;
  assert.equal(result.legacy.reasoning, 'high');
  assert.deepEqual(result.legacy.modelRouter?.entries[0]?.pricing, { inputPer1k: 1, outputPer1k: 2 });
  assert.equal(result.legacy.modelRouter?.roles?.main, 'm');
  assert.deepEqual(result.legacy.routePricing?.m, price);
});

test('推理档位沿用端口清单，文件不接受宿主价目表或遥测实例', () => {
  for (const reasoning of REASONING_EFFORTS) {
    assert.equal(ConfigSnapshotComposer.apply({ ...host(), reasoning }).reasoning, reasoning);
    assert.doesNotThrow(() => ConfigValidation.validateConfig({ reasoning, modelRouter: router }));
  }
  const grouped = ConfigFileCodec.nest({ reasoning: 'high', modelRouter: router });
  assert.deepEqual(grouped, { model: { reasoning: 'high', modelRouter: router } });
  assert.deepEqual(ConfigValidation.readEnvConfig({ [ENV.reasoning]: ' high ' }), { reasoning: 'high' });
  assert.throws(() => ConfigValidation.readEnvConfig({ [ENV.reasoning]: 'extreme' }), /reasoning/);
  assert.throws(() => ConfigValidation.normalizeConfig({ reasoning: 'extreme' }), /reasoning/);
  assert.throws(() => ConfigValidation.normalizeConfig({ routePricing: { m: price } }), /routePricing/);
  assert.throws(() => ConfigValidation.normalizeConfig({ runtimeTelemetry: true }), /runtimeTelemetry/);
});

test('单独的路由结构检查允许草稿，完整文件必须有可用策略和候选', () => {
  for (const input of [{ ...router, strategy: 'typo' }, { ...router, entries: [] }]) {
    const modelRouter = input as NonNullable<AttestConfig['modelRouter']>;
    assert.doesNotThrow(() => ConfigValidation.validateModelRouter({ modelRouter }));
    assert.throws(() => ConfigValidation.validateConfig({ modelRouter }), /modelRouter/);
  }
});

test('直接构造快照也拒绝错误策略、空路由、无效条目和不完整的遥测端口', () => {
  const invalid: ReadonlyArray<readonly [keyof AttestConfig, unknown]> = [
    ['reasoning', 'extreme'], ['modelRouter', { ...router, strategy: 'typo' }],
    ['modelRouter', { ...router, entries: [] }], ['modelRouter', { ...router, taskField: ' ' }],
    ['modelRouter', { ...router, roles: { main: ' ' } }], ['modelRouter', { ...router, entires: [] }],
    ['runtimeTelemetry', { record: () => 1 }],
  ];
  for (const [key, value] of invalid) {
    assert.throws(() => ConfigSnapshotComposer.apply({ ...host(), [key]: value }), {
      code: ErrorCode.CONFIG_ERROR, message: new RegExp('config[.]' + key),
    });
  }
  for (const fields of [
    { adapter: 'typo' }, { adaptr: 'mock' }, { maxContextTokens: Number.MAX_SAFE_INTEGER + 1 },
    { pricing: { ...price, outputPer1M: Infinity } }, { pricing: { ...price, inputPer1k: 1 } },
    { pricing: { inputPer1k: -1, outputPer1k: 2 } }, { pricing: { inputPer1k: 1, outputPer1k: Number.MAX_VALUE } },
  ]) {
    const modelRouter = { ...router, entries: [{ model: 'm', ...fields }] } as NonNullable<AttestConfig['modelRouter']>;
    assert.throws(() => ConfigSnapshotComposer.apply({ ...host(), modelRouter }), /config\.modelRouter/);
    assert.throws(() => ConfigValidation.validateConfig({ modelRouter }), /modelRouter/);
  }
});

test('文件和启动快照均拒绝同名异价、缺价和指向未知模型的角色', () => {
  const paid = { model: 'm', pricing: { inputPer1M: 1_000, outputPer1M: 1_000 } };
  const free = { model: 'm', pricing: { inputPer1M: 0, outputPer1M: 0 } };
  for (const entries of [
    [paid, free], [free, paid], [paid, { model: 'm' }],
    [paid, { model: 'm', pricing: { ...paid.pricing, cachedInputPer1M: 0 } }],
    [paid, { model: 'm', pricing: { ...paid.pricing, cacheWriteInputPer1M: 1 } }],
  ]) {
    const modelRouter = { ...router, entries };
    assert.throws(() => ConfigSnapshotComposer.apply({ ...host(), modelRouter }), /config\.modelRouter\.entries\.1\.pricing/);
    assert.throws(() => ConfigValidation.validateConfig({ modelRouter }), /同名模型/);
  }
  const modelRouter = { ...router, roles: { reviewer: 'absent' } };
  assert.throws(() => ConfigSnapshotComposer.apply({ ...host(), modelRouter }), /roles.*reviewer/);
  assert.throws(() => ConfigValidation.validateConfig({ modelRouter }), /roles.*reviewer/);
});

test('同名同价的不同提供方可共用模型名，旧单位换算后按相同价格预扣', async () => {
  const snapshot = ConfigSnapshotComposer.compose({
    ...host(), costBudgetUsd: 0.01,
    modelRouter: { ...router, roles: { reviewer: 'm' }, entries: [
      { model: 'm', adapter: 'mock', provider: 'deepseek', pricing: { inputPer1k: 1, outputPer1k: 1 } },
      { model: 'm', adapter: 'mock', provider: 'moonshot', pricing: { inputPer1M: 1_000, outputPer1M: 1_000 } },
      { model: 'n', adapter: 'mock', pricing: { inputPer1M: 0, outputPer1M: 0 } },
    ] },
  }, {});
  const request = {
    role: 'executor', messages: [{ role: 'user', content: 'x' }], tools: [], maxOutputTokens: 100,
  } as const;
  const limited = BudgetModelAssembler.assemble(snapshot.legacy, undefined, snapshot.costBudget);
  await assert.rejects(limited.model.generate(request), { code: ErrorCode.BUDGET_EXCEEDED });
  assert.equal(limited.costBudget?.spentUsd, 0);
  const funded = BudgetModelAssembler.assemble({ ...snapshot.legacy, costBudgetUsd: 1 });
  const { usage } = await funded.model.generate({ ...request, role: 'reviewer' });
  assert.ok(usage && funded.costBudget);
  const expected = (usage.promptTokens + usage.completionTokens) * 1_000 / 1_000_000;
  assert.ok(expected > 0 && Math.abs(funded.costBudget.spentUsd - expected) < 1e-12);
});

test('预算采用显式价目表，其次采用已换算为每百万 token 的路由价格', () => {
  const pricing = { inputPer1k: 0.001, outputPer1k: 0.003 };
  const snapshot = ConfigSnapshotComposer.compose({
    ...host(), costBudgetUsd: 10, routePricing: { m: price },
    modelRouter: {
      strategy: 'least-cost',
      entries: [{ model: 'm', adapter: 'mock', pricing }, { model: 'n', adapter: 'mock', pricing }],
    },
  }, {});
  const { costBudget } = BudgetModelAssembler.assemble(snapshot.legacy, undefined, snapshot.costBudget);
  assert.deepEqual(costBudget?.priceFor('m'), price);
  assert.deepEqual(costBudget?.priceFor('n'), { inputPer1M: 1, outputPer1M: 3 });
});

test('SDK 价目表只接受完整的每百万 token 单价，包含缓存读写价', () => {
  for (const m of [
    { inputPer1k: 1, outputPer1k: 2 }, { inputPer1M: 1 }, { ...price, cachedInputPer1M: -1 },
    { ...price, cacheWriteInputPer1M: NaN }, { ...price, extra: 0 }, { ...price, outputPer1M: Infinity },
  ]) {
    assert.throws(() => ConfigSnapshotComposer.apply({ ...host(), routePricing: { m } as AttestConfig['routePricing'] }),
      /config\.routePricing/);
  }
});
