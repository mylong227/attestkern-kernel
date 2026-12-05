/**
 * OpenAI 兼容 usage 解析：部分缺失不得伪造成「权威全 0 用量」。
 *
 * 回归：网关回 `usage: {}`（或只给 total）时，旧实现返回 {prompt:0,completion:0}，
 * 让 BudgetedModel 不再走本地估算、成本账本记 $0、硬熔断永不触发。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';

const modelOf = (): OpenAiCompatibleModel =>
  new OpenAiCompatibleModel({ baseUrl: 'http://127.0.0.1:1', apiKey: 'test', model: 'test' });

const usageOf = (model: OpenAiCompatibleModel, raw: unknown): { totalTokens: number } | undefined =>
  (model as unknown as { usageOf(value: unknown): { totalTokens: number } | undefined }).usageOf(raw);

test('usage 全缺 ⇒ undefined（交给估算兜底）', () => {
  const model = modelOf();
  assert.equal(usageOf(model, {}), undefined);
  assert.equal(usageOf(model, null), undefined);
});

test('usage 部分缺失 ⇒ undefined（交给估算兜底，不把缺侧记 0）', () => {
  const model = modelOf();
  // 只给 total 或只给一侧：无法区分「真的 0」与「网关没给」，一律交估算。
  assert.equal(usageOf(model, { total_tokens: 1000 }), undefined);
  assert.equal(usageOf(model, { prompt_tokens: 10 }), undefined);
  assert.equal(usageOf(model, { completion_tokens: 5 }), undefined);
});

test('usage 双侧齐全 ⇒ 可用计数（total 不低于 prompt+completion）', () => {
  const model = modelOf();
  const usage = usageOf(model, { prompt_tokens: 10, completion_tokens: 5 });
  assert.ok(usage !== undefined);
  assert.equal(usage.totalTokens, 15);
});
