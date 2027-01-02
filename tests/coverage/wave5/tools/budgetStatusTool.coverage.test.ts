/**
 * 覆盖补测：`adapters/tool/meta/budgetStatusTool.ts`（成本预算自查）。
 *
 * CostBudget 端口用快照桩（读快照不产生调用花费），覆盖「全部有价目 / 未定价 / 未计量」三类文案。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BudgetStatusTool } from '../../../../src/kernel/adapters/tool/meta/budgetStatusTool.ts';
import type { BudgetSnapshot } from '../../../../src/contracts/ports/model/budgetSnapshot.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const context: ToolContext = { sessionId: 'sess-budget', workspaceRoot: process.cwd() };
const call: ToolCall = { id: 'call-budget', name: 'budget_status', arguments: {} };

const snapshot = (overrides: Partial<BudgetSnapshot> = {}): BudgetSnapshot => ({
  limitUsd: 10,
  spentUsd: 1.23456789,
  remainingUsd: 8.76543211,
  totalPromptTokens: 1000,
  totalCompletionTokens: 200,
  cachedPromptTokens: 300,
  savedUsd: 0.01234567,
  softLimitUsd: 8,
  softExceeded: false,
  degradeSuggested: false,
  exceeded: false,
  unpricedModels: [],
  unmeasuredModels: [],
  priceVersion: 'test-version',
  usageByModel: [],
  attempts: [],
  ...overrides,
});

const budgetOf = (snap: BudgetSnapshot) => ({ snapshot: (): BudgetSnapshot => snap });

const outputOf = async (snap: BudgetSnapshot): Promise<Record<string, unknown>> => {
  const tool = new BudgetStatusTool(budgetOf(snap));
  const result = await tool.handle(call, context);
  assert.equal(result.ok, true);
  return JSON.parse(String(result.output)) as Record<string, unknown>;
};

test('工具定义：无参数', () => {
  const tool = new BudgetStatusTool(budgetOf(snapshot()));
  assert.equal(tool.definition.name, 'budget_status');
  assert.deepEqual(tool.definition.parameters.properties, {});
  assert.equal(tool.definition.parameters.required, undefined);
});

test('快照全字段回传；花费/剩余/缓存折抵/软阈值按 6 位小数收窄', async () => {
  const output = await outputOf(snapshot());
  assert.deepEqual(
    {
      limitUsd: output['limitUsd'],
      spentUsd: output['spentUsd'],
      remainingUsd: output['remainingUsd'],
      totalPromptTokens: output['totalPromptTokens'],
      totalCompletionTokens: output['totalCompletionTokens'],
      cachedPromptTokens: output['cachedPromptTokens'],
      savedUsd: output['savedUsd'],
      softLimitUsd: output['softLimitUsd'],
      softExceeded: output['softExceeded'],
      degradeSuggested: output['degradeSuggested'],
      exceeded: output['exceeded'],
    },
    {
      limitUsd: 10,
      spentUsd: 1.234568,
      remainingUsd: 8.765432,
      totalPromptTokens: 1000,
      totalCompletionTokens: 200,
      cachedPromptTokens: 300,
      savedUsd: 0.012346,
      softLimitUsd: 8,
      softExceeded: false,
      degradeSuggested: false,
      exceeded: false,
    },
  );
});

test('全部命中价目表且用量可计量 ⇒ 两条乐观说明', async () => {
  const output = await outputOf(snapshot({ unpricedModels: [], unmeasuredModels: [] }));
  assert.equal(output['pricingNote'], '全部调用命中价目表，花费按已知单价累计。');
  assert.equal(output['usageNote'], '全部调用的 token 用量均来自端点回传。');
  assert.deepEqual(output['unpricedModels'], []);
  assert.deepEqual(output['unmeasuredModels'], []);
});

test('预算工具只展示待核对数，不泄露宿主对账凭据', async () => {
  const output = await outputOf(snapshot({ unmeasuredModels: ['m'], pendingUsage: [
    { attemptId: 'host-claim', model: 'm', priceSource: 'exact', reservedUsd: 0.2, priceVersion: 'p1' },
  ] }));
  assert.equal(output['pendingUsageCount'], 1);
  assert.match(String(output['usageNote']), /未决保留额/u);
  assert.doesNotMatch(JSON.stringify(output), /host-claim/u);
});

test('存在未定价模型 ⇒ 明示兜底价估算与偏差风险，并列出模型名', async () => {
  const output = await outputOf(snapshot({ unpricedModels: ['local-model', 'cheap-model'] }));
  assert.match(String(output['pricingNote']), /没有价目/);
  assert.match(String(output['pricingNote']), /local-model, cheap-model/);
  assert.match(String(output['pricingNote']), /估算/);
  assert.deepEqual(output['unpricedModels'], ['local-model', 'cheap-model']);
});

test('unmeasuredModels 缺省（旧快照）⇒ 视作空并给乐观说明', async () => {
  const snap = snapshot();
  delete (snap as { unmeasuredModels?: readonly string[] }).unmeasuredModels;
  const output = await outputOf(snap);
  assert.deepEqual(output['unmeasuredModels'], []);
  assert.equal(output['usageNote'], '全部调用的 token 用量均来自端点回传。');
});

test('存在未计量模型 ⇒ 明示「按 0 记账、花费可能被低估」并列出模型名', async () => {
  const output = await outputOf(snapshot({ unmeasuredModels: ['broken-usage'] }));
  assert.match(String(output['usageNote']), /按 0 记账/);
  assert.match(String(output['usageNote']), /broken-usage/);
  assert.match(String(output['usageNote']), /低估/);
});

test('熔断 / 软阈值 / 建议降级标记原样回传', async () => {
  const output = await outputOf(snapshot({ exceeded: true, softExceeded: true, degradeSuggested: true }));
  assert.equal(output['exceeded'], true);
  assert.equal(output['softExceeded'], true);
  assert.equal(output['degradeSuggested'], true);
});
