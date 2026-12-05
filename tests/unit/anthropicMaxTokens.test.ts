/**
 * Anthropic `max_tokens` 不得突破调用方上界（2026-12-05 CR P1）。
 *
 * 旧实现无条件 `Math.max(调用方值, 4096)`：即使未启用 thinking，也把 `maxOutputTokens: 200`
 * 静默抬成 4096，`ModelRequest.maxOutputTokens` 的成本上界承诺失效。
 * 新行为：未启用 thinking 时原样下发；启用 thinking 时才抬到 `budget + 1` 地板。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';
import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';

afterEach(() => vi.unstubAllGlobals());

/** 用桩 fetch 抓请求体。 */
const captureBody = (): { value: Record<string, unknown> | undefined } => {
  const seen: { value: Record<string, unknown> | undefined } = { value: undefined };
  vi.stubGlobal('fetch', async (_url: string, init?: { body?: unknown }) => {
    seen.value = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
  return seen;
};

const request = (): ModelRequest => ({ messages: [{ role: 'user', content: 'hi' }], tools: [] });

test('未启用 thinking：显式 maxOutputTokens 原样下发', async () => {
  const seen = captureBody();
  const model = new AnthropicModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'm' });
  await model.generate({ ...request(), maxOutputTokens: 200 });
  assert.equal(seen.value?.['max_tokens'], 200);
  assert.equal(seen.value?.['thinking'], undefined);
});

test('未启用 thinking 且未给上限：回落配置缺省（4096），而不是无限', async () => {
  const seen = captureBody();
  const model = new AnthropicModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'm' });
  await model.generate(request());
  assert.equal(seen.value?.['max_tokens'], 4096);
});

test('启用 thinking：max_tokens 必须高于 thinking 预算（协议硬约束）', async () => {
  const seen = captureBody();
  const model = new AnthropicModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'm' });
  await model.generate({ ...request(), reasoningEffort: 'high', maxOutputTokens: 200 });
  const thinking = seen.value?.['thinking'] as { budget_tokens?: number } | undefined;
  assert.ok(thinking?.budget_tokens !== undefined, 'thinking 必须下发 budget_tokens');
  assert.ok(
    Number(seen.value?.['max_tokens']) > Number(thinking?.budget_tokens),
    'max_tokens 必须大于 budget_tokens',
  );
});
