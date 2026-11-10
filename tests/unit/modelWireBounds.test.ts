/**
 * 模型 wire 侧的内存边界（2026-11-10 内存审计回归）。
 *
 *  A. OpenAI 兼容流的 `tool_calls[].index` 是不可信输入，旧实现直接当数组下标 ⇒
 *     `index: 1e7` 会把 `toolBlocks` 撑成上亿长度的稀疏数组（map/filter 逐洞探测，秒级挂死）；
 *  B. Ollama NDJSON 行缓冲无上限：持续推送不含 `\n` 的字节会单调增长直到 OOM；
 *  C. 非流式响应体 `response.text()` 整读无上限：HTTP 200 的超大错误页造成内存尖峰。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LlamaCppModel } from '../../src/kernel/adapters/model/llamaCppModel.ts';
import { ModelResponseShape } from '../../src/kernel/adapters/model/modelResponseShape.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';

/** 一条最小请求。 */
const request: ModelRequest = { messages: [{ role: 'user', content: 'hi' }], tools: [] };

/** 在 fetch 被替换的作用域内跑一段逻辑（结束后必定还原）。 */
const withFetch = async (make: (url: string) => Response, run: () => Promise<void>): Promise<void> => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => make(String(input))) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
};

test('OpenAI 流：超大 tool_calls index 不得撑大数组，调用仍可正确归并', async () => {
  const frames = [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 10_000_000,
                id: 'call_huge',
                function: { name: 'read_file', arguments: '{"path":"a.ts"}' },
              },
            ],
          },
        },
      ],
    })}`,
    `data: ${JSON.stringify({ choices: [{ finish_reason: 'tool_calls' }] })}`,
    'data: [DONE]',
  ];
  await withFetch(
    () =>
      new Response(frames.join('\n\n') + '\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    async () => {
      const model = new OpenAiCompatibleModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'openai-test',
      });
      const started = Date.now();
      const output = await model.stream(request, { onText: () => undefined });
      assert.ok(Date.now() - started < 5_000, '超大 index 不得造成秒级挂死');
      assert.equal(output.toolCalls?.length, 1);
      assert.equal(output.toolCalls?.[0]?.id, 'call_huge');
      assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts' });
    },
  );
});

test('Ollama NDJSON：不含换行的超长流在上限处结构化中止', async () => {
  const chunk = new Uint8Array(1024 * 1024).fill(0x61);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (sent >= 17) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(chunk);
    },
  });
  await withFetch(
    () => new Response(stream, { status: 200 }),
    async () => {
      const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'ollama-test' });
      await assert.rejects(
        () => model.stream(request, { onText: () => undefined }),
        (error: unknown) => error instanceof ModelCallError && error.retryable === false,
      );
    },
  );
});

test('非流式响应体：超过字节上限即中止，不把整份 body 读成字符串', async () => {
  const chunk = new Uint8Array(1024 * 1024).fill(0x20);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (sent >= 34) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(chunk);
    },
  });
  const response = new Response(stream, { status: 200 });
  await assert.rejects(
    () => ModelResponseShape.read(response, 'test'),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.retryable === false &&
      /上限/u.test(error.message),
  );
});
