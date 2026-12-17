/**
 * 出货默认模型的价目覆盖判据（2026-12-12 CR P2-10）。
 *
 * `routePricing.ts` 的 JSDoc 曾声称存在本文件，但仓库里没有——「新增出货预设若无价目，
 * 门禁当场变红」的承诺是空的。本判据从数据文件读出货默认模型，逐个核对：
 * 要么命中价目表（精确/前缀），要么在 `UNPRICED_DEFAULT_FAMILIES` 里有**显式登记**；
 * 都不满足即红（否则会静默落兜底价，硬预算熔断过晚或过早）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  DEFAULT_FALLBACK_PRICE,
  DEFAULT_ROUTE_PRICING,
  RoutePricing,
} from '../../src/kernel/adapters/model/routePricing.ts';
import { providerPresets } from '../../src/kernel/config/providerPresets.ts';
import { builtinDefaults } from '../../src/kernel/util/builtinDefaults.ts';

interface PresetRow {
  readonly models?: readonly string[];
  readonly defaultModel?: string;
}

/** 从数据文件收集出货默认模型（厂商预设 + 适配器兜底）。 */
const shipmentModels = (): readonly string[] => {
  const providers = builtinDefaults.json('providers') as { presets?: readonly PresetRow[] };
  const endpoints = builtinDefaults.json('endpoints') as {
    modelAdapters?: readonly { model?: string }[];
  };
  const fromPresets = (providers.presets ?? []).flatMap((preset) => [
    ...(preset.models ?? []),
    ...(preset.defaultModel === undefined ? [] : [preset.defaultModel]),
  ]);
  const fromAdapters = (endpoints.modelAdapters ?? []).flatMap((adapter) =>
    adapter.model === undefined ? [] : [adapter.model],
  );
  return [...new Set([...fromPresets, ...fromAdapters])];
};

test('出货默认模型必须命中价目表或有显式未定价登记', () => {
  const pricing = new Map(Object.entries(DEFAULT_ROUTE_PRICING));
  const models = shipmentModels();
  assert.ok(models.length > 0, '数据文件必须给出出货默认模型（空集合不能判 OK）');
  const uncovered = models.filter((model) => {
    const resolution = RoutePricing.resolve(model, pricing, DEFAULT_FALLBACK_PRICE);
    return resolution.source === 'fallback' && RoutePricing.unpricedDefaultFor(model) === null;
  });
  assert.deepEqual(uncovered, [], `以下出货模型既无价目也无未定价登记：${uncovered.join(', ')}`);
});

test('DeepSeek V4.1 Flash 使用官方 deepseek-flash ID 出货且保留旧别名', () => {
  const preset = providerPresets.byId('deepseek');
  assert.ok(preset !== undefined);
  assert.ok(preset.models.includes('deepseek-flash'));
  assert.ok(preset.models.includes('deepseek-v4-flash'));

  const resolution = RoutePricing.resolve(
    'deepseek-flash',
    new Map(Object.entries(DEFAULT_ROUTE_PRICING)),
    DEFAULT_FALLBACK_PRICE,
  );
  assert.equal(resolution.source, 'exact');
  assert.deepEqual(resolution.price, DEFAULT_ROUTE_PRICING['deepseek-flash']);
});

test('未知模型的兜底价来源如实标为 fallback', () => {
  const resolution = RoutePricing.resolve(
    'totally-unknown-model',
    new Map(Object.entries(DEFAULT_ROUTE_PRICING)),
    DEFAULT_FALLBACK_PRICE,
  );
  assert.equal(resolution.source, 'fallback');
  assert.deepEqual(resolution.price, DEFAULT_FALLBACK_PRICE);
});

test('价目表加载 fail-closed：负价 / 缺兜底价 / 非对象条目一律拒绝', () => {
  assert.throws(() => RoutePricing.loadPricing(null), /顶层应为对象/u);
  const fallbackPrice = { inputPer1M: 1, outputPer1M: 3 };
  assert.throws(() => RoutePricing.loadPricing({ fallbackPrice, routePricing: null }), /routePricing/u);
  assert.throws(() => RoutePricing.loadPricing({
    routePricing: {}, fallbackPrice: { ...fallbackPrice, outputPer1M: -1 },
  }), /fallbackPrice 含负价/u);
  assert.throws(
    () =>
      RoutePricing.loadPricing({
        fallbackPrice: { inputPer1M: 1, outputPer1M: 3 },
        routePricing: { bad: { inputPer1M: -1, outputPer1M: 3 } },
      }),
    /负价/u,
  );
  assert.throws(
    () => RoutePricing.loadPricing({ routePricing: {} }),
    /fallbackPrice/u,
  );
  assert.throws(
    () =>
      RoutePricing.loadPricing({
        fallbackPrice: { inputPer1M: 1, outputPer1M: 3 },
        routePricing: { bad: { inputPer1M: '1', outputPer1M: 3 } },
      }),
    /形状非法/u,
  );
});

test('价目表加载：合法数据原样返回（含可选缓存价）', () => {
  const loaded = RoutePricing.loadPricing({
    fallbackPrice: { inputPer1M: 1, outputPer1M: 3 },
    routePricing: { 'demo-model': { inputPer1M: 0.5, outputPer1M: 2, cachedInputPer1M: 0.1 } },
  });
  assert.deepEqual(loaded.routePricing['demo-model'], {
    inputPer1M: 0.5,
    outputPer1M: 2,
    cachedInputPer1M: 0.1,
  });
  assert.deepEqual(loaded.fallbackPrice, { inputPer1M: 1, outputPer1M: 3 });
});
