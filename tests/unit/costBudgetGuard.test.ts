/**
 * 成本预算的 fail-closed 计量（2026-11-08 审计 P0-3 回归）。
 *
 * 复现：`record` 一次缺 `promptTokens` 的 usage，再记一次巨额调用——旧实现
 * `promptTokens += undefined` 得到 NaN，`spentUsd` 永久 NaN，`NaN >= limitUsd` 恒 false
 * ⇒ 硬预算**不再阻断**。修复后：畸形字段按 0 累计、累计值保持有限、熔断仍触发，
 * 且快照自报 `unmeasuredModels`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CostBudget } from '../../src/kernel/adapters/model/costBudget.ts';
import { TokenCount } from '../../src/kernel/core/turn/tokenCount.ts';
import { BudgetedModel } from '../../src/kernel/adapters/model/budgetedModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import type { ModelUsage, RoutePrice } from '../../src/contracts/ports/model/model.ts';

/** 测试价目：每百万 token 1 USD（便于用大调用量精确跨过硬预算）。 */
const pricing = new Map<string, RoutePrice>([['measure-test', { inputPer1M: 1, outputPer1M: 1 }]]);

test('响应失败时已知的模型用量仍记入费用', async () => {
  const budget = new CostBudget(1, pricing);
  const model = new BudgetedModel({ name: 'measure-test', generate: async () => {
    throw new ModelCallError('invalid request', { status: 400, retryable: false,
      usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } });
  } }, budget);
  await assert.rejects(model.generate({ messages: [], tools: [], maxOutputTokens: 20 }), ModelCallError);
  assert.ok(Math.abs(budget.spentUsd - 12 / 1_000_000) < 1e-12);
});

test('TokenCount.of：缺失/NaN/Infinity/负数/非数字一律收窄为 0', () => {
  assert.equal(TokenCount.of(12), 12);
  assert.equal(TokenCount.of(0), 0);
  assert.equal(TokenCount.of(3.5), 3.5);
  assert.equal(TokenCount.of(undefined), 0);
  assert.equal(TokenCount.of(null), 0);
  assert.equal(TokenCount.of(Number.NaN), 0);
  assert.equal(TokenCount.of(Number.POSITIVE_INFINITY), 0);
  assert.equal(TokenCount.of(Number.NEGATIVE_INFINITY), 0);
  assert.equal(TokenCount.of(-1), 0);
  assert.equal(TokenCount.of('12'), 0);
  assert.equal(TokenCount.isCount(3), true);
  assert.equal(TokenCount.isCount(Number.NaN), false);
  assert.equal(TokenCount.isCount(-1), false);
});

test('CostBudget：缺 promptTokens 的 usage 不再把 spentUsd 污染成 NaN，熔断仍触发', () => {
  const budget = new CostBudget(1, pricing);
  // 审计复现的最小形态：必填字段在运行期是 undefined（wire 层缺字段）。
  const malformed = {
    promptTokens: undefined,
    completionTokens: 0,
    totalTokens: 0,
  } as unknown as ModelUsage;
  budget.record('measure-test', malformed);
  budget.record('measure-test', {
    promptTokens: 1_000_000,
    completionTokens: 1_000_000,
    totalTokens: 2_000_000,
  });

  assert.equal(Number.isFinite(budget.spentUsd), true);
  assert.equal(budget.spentUsd > 0, true);
  assert.equal(budget.exceeded, true);
  assert.throws(() => budget.ensureWithin('measure-test'), /成本硬预算已耗尽/u);
  assert.deepEqual(budget.snapshot().unmeasuredModels, ['measure-test']);
  const json = JSON.stringify(budget.snapshot());
  assert.equal(json.includes('null'), false);
  assert.equal(json.includes('NaN'), false);
});

test('CostBudget：NaN/负数计数字段按 0 累计且快照仍为纯有限数', () => {
  const budget = new CostBudget(10, pricing);
  budget.record('measure-test', {
    promptTokens: Number.NaN,
    completionTokens: Number.NaN,
    totalTokens: Number.NaN,
    cachedPromptTokens: Number.NaN,
    cacheCreationPromptTokens: -5,
  });
  assert.equal(budget.spentUsd, 0);
  assert.equal(budget.totalPromptTokens, 0);
  assert.equal(budget.totalCompletionTokens, 0);
  assert.equal(budget.cachedPromptTokens, 0);
  const snapshot = budget.snapshot();
  assert.deepEqual(snapshot.unmeasuredModels, ['measure-test']);
  for (const value of [
    snapshot.limitUsd,
    snapshot.spentUsd,
    snapshot.remainingUsd,
    snapshot.totalPromptTokens,
    snapshot.totalCompletionTokens,
    snapshot.cachedPromptTokens,
    snapshot.savedUsd,
    snapshot.softLimitUsd,
  ]) {
    assert.equal(Number.isFinite(value), true);
  }
});

test('CostBudget：warn（非阻断）模式下越过硬预算后回调只触发一次（不刷告警）', () => {
  let exceededCalls = 0;
  const budget = new CostBudget(
    1,
    pricing,
    { inputPer1M: 1, outputPer1M: 1 },
    () => {
      exceededCalls += 1;
    },
    false,
  );
  const huge = {
    promptTokens: 1_000_000,
    completionTokens: 1_000_000,
    totalTokens: 2_000_000,
  } as ModelUsage;
  // 越限后继续调用：非阻断模式下 record 不再被 ensureWithin 短路，旧实现每次都再回调。
  for (let index = 0; index < 5; index += 1) budget.record('measure-test', huge);
  assert.equal(budget.exceeded, true);
  assert.equal(exceededCalls, 1, '硬阈值回调必须只触发一次（否则每个调用一条 budget.exceeded 告警）');
});
