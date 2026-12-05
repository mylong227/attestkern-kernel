import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import { GeminiModel } from '../../src/kernel/adapters/model/geminiModel.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';

afterEach(() => vi.unstubAllGlobals());
const request: ModelRequest = { messages: [{ role: 'user', content: 'hi' }], tools: [] };
const stub = (body: unknown): void => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
};

test('OpenAI：reasoning_content 归一为 thinking.text', async () => {
  stub({ choices: [{ message: { content: 'hi', reasoning_content: 'why' }, finish_reason: 'stop' }] });
  const output = await new OpenAiCompatibleModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'm' }).generate(request);
  assert.equal(output.thinking?.text, 'why');
});

test('Anthropic：thinking 块归一为 thinking.text/signature', async () => {
  stub({ content: [{ type: 'thinking', thinking: 'why', signature: 'sig' }, { type: 'text', text: 'hi' }], stop_reason: 'end_turn' });
  const output = await new AnthropicModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'm' }).generate(request);
  assert.deepEqual(output.thinking, { text: 'why', signature: 'sig' });
});

test('Gemini：函数调用签名归一为 thinkingSignature', async () => {
  stub({ candidates: [{ content: { parts: [{ functionCall: { id: 'c1', name: 'read_file', args: { path: 'a' }, thoughtSignature: 'sig' } }] }, finishReason: 'STOP' }] });
  const output = await new GeminiModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'gemini-test' }).generate(request);
  assert.equal(output.toolCalls?.[0]?.thinkingSignature, 'sig');
});
