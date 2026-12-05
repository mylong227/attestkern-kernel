/**
 * 模型适配器契约套件（F-24 的「行为差异有共享断言」部分）：
 * 四家适配器对同一组不可变输出语义（text / usage / 工具调用）必须归一，
 * 差异只允许留在各自 wire 解析里。用全局 fetch 桩喂最小响应，不联网。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import { GeminiModel } from '../../src/kernel/adapters/model/geminiModel.ts';
import { LlamaCppModel } from '../../src/kernel/adapters/model/llamaCppModel.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';

afterEach(() => vi.unstubAllGlobals());

const request: ModelRequest = { messages: [{ role: 'user', content: 'hi' }], tools: [] };

const stubJson = (body: unknown): void => {
  vi.stubGlobal('fetch', async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
};

test('OpenAI 兼容：text / usage 归一', async () => {
  stubJson({
    choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  });
  const model = new OpenAiCompatibleModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'm' });
  const output = await model.generate(request);
  assert.equal(output.text, 'hi');
  assert.equal(output.usage?.promptTokens, 3);
  assert.equal(output.usage?.completionTokens, 2);
  assert.equal(output.finishReason, 'stop');
});

test('Anthropic：text / usage 归一', async () => {
  stubJson({
    content: [{ type: 'text', text: 'hi' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 3, output_tokens: 2 },
  });
  const model = new AnthropicModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'm' });
  const output = await model.generate(request);
  assert.equal(output.text, 'hi');
  assert.equal(output.usage?.promptTokens, 3);
  assert.equal(output.usage?.completionTokens, 2);
});

test('Gemini：text / usage 归一', async () => {
  stubJson({
    candidates: [{ content: { parts: [{ text: 'hi' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
  });
  const model = new GeminiModel({ baseUrl: 'http://stub', apiKey: 'k', model: 'gemini-test' });
  const output = await model.generate(request);
  assert.equal(output.text, 'hi');
  assert.equal(output.usage?.promptTokens, 3);
  assert.equal(output.usage?.completionTokens, 2);
});

test('llama.cpp / Ollama：text / usage 归一', async () => {
  stubJson({
    message: { content: 'hi' },
    done: true,
    done_reason: 'stop',
    prompt_eval_count: 3,
    eval_count: 2,
  });
  const model = new LlamaCppModel({ baseUrl: 'http://stub', model: 'm' });
  const output = await model.generate(request);
  assert.equal(output.text, 'hi');
  assert.equal(output.usage?.promptTokens, 3);
  assert.equal(output.usage?.completionTokens, 2);
});
