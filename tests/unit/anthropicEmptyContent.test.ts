import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';

afterEach(() => vi.unstubAllGlobals());

test('Anthropic：空正文的 assistant 消息不得发送空 text（防 400）', async () => {
  let sent: { messages?: readonly { role: string; content: unknown }[] } = {};
  vi.stubGlobal('fetch', async (_url: string, init?: { body?: unknown }) => {
    sent = JSON.parse(String(init?.body)) as typeof sent;
    return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  const model = new AnthropicModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'm' });
  const request: ModelRequest = {
    messages: [
      { role: 'assistant', content: '' },
      { role: 'user', content: 'hi' },
    ],
    tools: [],
  };
  await model.generate(request);
  const assistant = sent.messages?.[0];
  assert.ok(assistant !== undefined);
  assert.notEqual(assistant.content, '', '空字符串会被 Anthropic 拒绝');
  assert.deepEqual(assistant.content, [{ type: 'text', text: ' ' }]);
});
