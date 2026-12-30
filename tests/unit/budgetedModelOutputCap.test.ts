/**
 * 硬预算的缺省输出上界判据（2026-12-05 CR P1）。
 *
 * 旧行为：启用 `costBudgetUsd` 但没配 `ATTESTKERN_MAX_OUTPUT_TOKENS` / 回合 token 预算时，
 * 请求不带 `maxOutputTokens`，`CostBudget` 无法给出费用上界而拒绝**每一次**调用。
 * 新行为：`BudgetedModel` 用缺省 cap 预占，显式请求值优先，且不改写调用方的请求对象。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import { BudgetedModel } from '../../src/kernel/adapters/model/budgetedModel.ts';
import { CostBudget } from '../../src/kernel/adapters/model/costBudget.ts';

const request = (): ModelRequest => ({
  messages: [{ role: 'user', content: 'hi' }],
  tools: [],
});

/** 记录收到的请求并返回带 usage 的输出。 */
const recordingModel = (seen: ModelRequest[]): ModelPort => ({
  name: 'probe-model',
  generate: async (input: ModelRequest): Promise<ModelOutput> => {
    seen.push(input);
    return { text: 'done', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
  },
});

test('只配 costBudgetUsd：缺省输出上界让调用可执行并记账', async () => {
  const seen: ModelRequest[] = [];
  const budget = new CostBudget(5, new Map());
  const model = new BudgetedModel(recordingModel(seen), budget);
  const original = Object.freeze(request());
  const output = await model.generate(original);
  assert.equal(output.text, 'done');
  assert.equal(seen.length, 1);
  assert.equal(original.maxOutputTokens, undefined, '不得改写调用方请求');
  assert.equal(seen[0]?.maxOutputTokens, BudgetedModel.DEFAULT_OUTPUT_TOKEN_CAP, '底层请求必须落实预占上限');
  assert.ok(budget.spentUsd > 0, '成功后必须按 usage 记账');
});

test('显式 maxOutputTokens 优先于缺省 cap', async () => {
  const seen: ModelRequest[] = [];
  const budget = new CostBudget(5, new Map());
  const model = new BudgetedModel(recordingModel(seen), budget, 8192);
  await model.generate({ ...request(), maxOutputTokens: 64 });
  assert.equal(seen[0]?.maxOutputTokens, 64);
});

test('缺省 cap 可注入（成本上界随部署收紧）', async () => {
  const budget = new CostBudget(0.000001, new Map());
  const model = new BudgetedModel(recordingModel([]), budget, 1);
  await assert.rejects(
    () => model.generate(request()),
    /预算|budget/u,
    '极紧的缺省 cap 必须真的参与预占估算（而不是空转）',
  );
});
