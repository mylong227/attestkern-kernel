/**
 * 模型适配器的 wire 完整性与工具配对（2026-11-07 审计 P0 回归）。
 *
 * 覆盖三条真实会 400 / 会静默半截执行的缺陷：
 *  A. Anthropic 工具轮：assistant.tool_use 与 user.tool_result 必须按 id 配对；
 *  B. Anthropic 断流：EOF 前没有 message_stop / stop_reason ⇒ 必须失败（不得返回半截结果）；
 *  C. OpenAI 兼容畸形帧：必须抛结构化 ModelCallError（不得裸 SyntaxError）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';

/** 在 fetch 被替换的作用域内跑一段逻辑（结束后必定还原）。 */
const withFetch = async (
  impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  run: () => Promise<void>,
): Promise<void> => {
  const original = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
};

const sseResponse = (frames: readonly string[]): Response =>
  new Response(frames.join('\n\n') + '\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

const request = (messages: ModelRequest['messages']): ModelRequest => ({ messages, tools: [] });

test('Anthropic：assistant.tool_use 与 tool.tool_result 按 id 配对（工具轮不再 400）', async () => {
  const bodies: Record<string, unknown>[] = [];
  await withFetch(
    async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-test',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
    async () => {
      const model = new AnthropicModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'claude-test',
      });
      await model.generate(
        request([
          { role: 'user', content: '读一下 a.ts' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'toolu_1', name: 'read_file', arguments: { path: 'a.ts' } }],
          },
          { role: 'tool', content: 'file body', toolCallId: 'toolu_1' },
        ]),
      );
    },
  );
  const messages = bodies[0]?.['messages'] as { role: string; content: unknown }[];
  assert.deepEqual(messages[1]?.content, [
    { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } },
  ]);
  assert.deepEqual(messages[2]?.content, [
    { type: 'tool_result', tool_use_id: 'toolu_1', content: 'file body' },
  ]);
});

test('Anthropic：断流（无 message_stop / stop_reason）必须 fail-closed', async () => {
  await withFetch(
    async () =>
      sseResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"半截"}}',
      ]),
    async () => {
      const model = new AnthropicModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'claude-test',
      });
      await assert.rejects(
        model.stream(request([{ role: 'user', content: 'hi' }]), { onText: () => {} }),
        (error: unknown) => error instanceof ModelCallError && error.retryable === false,
      );
    },
  );
});

test('OpenAI 兼容：畸形 SSE 帧抛结构化 ModelCallError（不裸 SyntaxError）', async () => {
  await withFetch(
    async () => sseResponse(['data: {not-json']),
    async () => {
      const model = new OpenAiCompatibleModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'openai-test',
      });
      await assert.rejects(
        model.stream(request([{ role: 'user', content: 'hi' }]), { onText: () => {} }),
        (error: unknown) => error instanceof ModelCallError && error.retryable === false,
      );
    },
  );
});
