/**
 * Ollama / llama.cpp 流式**正常收尾**判据（2026-12-05 CR P0）。
 *
 * 旧实现在 `for await (const piece of body)` 的循环体内、收到 `done:true` 后直接
 * `await body.cancel()`：此时流仍被迭代器锁定，WHATWG 要求 cancel reject
 * （`TypeError: ReadableStream is locked`）⇒ 每个正常结束的流式响应都被当成模型失败。
 * 本文件用桩 `fetch` 构造 NDJSON 流，钉住「正常收尾必须成功且文本完整」。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';

import { LlamaCppModel } from '../../src/kernel/adapters/model/llamaCppModel.ts';

const originalFetch = globalThis.fetch;

/** 用给定 NDJSON 文本构造一个 200 响应。 */
const respondWith = (ndjson: string): void => {
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(ndjson));
          controller.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
    );
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('同一工具槽从对象切换到参数片段时，只返回合并后的调用与用量', async () => {
  const frame = (args: unknown, done: boolean): string => JSON.stringify({
    message: { tool_calls: [{ index: 0, function: { name: 'lookup', arguments: args } }] },
    done, ...(done ? { done_reason: 'stop', prompt_eval_count: 3, eval_count: 2 } : {}),
  });
  respondWith([frame({}, false), frame('{"id":3}', true), ''].join('\n'));
  const model = new LlamaCppModel({ baseUrl: 'http://127.0.0.1:1', model: 'probe' });
  const stream = model as unknown as {
    streamRequest(...args: [...Parameters<LlamaCppModel['stream']>, undefined]): ReturnType<LlamaCppModel['stream']>;
  };
  const output = await stream.streamRequest(
    { messages: [{ role: 'user', content: 'hi' }], tools: [] }, { onText: () => undefined }, undefined,
  );
  assert.equal(output.toolCalls?.length, 1);
  assert.deepEqual(output.toolCalls?.[0]?.arguments, { id: 3 });
  assert.equal(output.usage?.completionTokens, 2);
});

test('done:true 正常收尾：流式调用成功、文本完整、usage 入账', async () => {
  respondWith(
    '{"message":{"content":"hello"},"done":false}\n' +
      '{"message":{"content":" world"},"done":true,"done_reason":"stop","prompt_eval_count":3,"eval_count":2}\n',
  );
  const model = new LlamaCppModel({ baseUrl: 'http://127.0.0.1:1', model: 'probe' });
  const deltas: string[] = [];
  const output = await model.stream(
    { messages: [{ role: 'user', content: 'hi' }], tools: [] },
    { onText: (text) => deltas.push(text) },
  );
  assert.equal(output.text, 'hello world');
  assert.deepEqual(deltas, ['hello', ' world']);
  assert.equal(output.usage?.promptTokens, 3);
  assert.equal(output.usage?.completionTokens, 2);
});

test('流结束后取消读取失败不丢结果，只有配对成功的工具消息才带名称', async () => {
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new TextEncoder().encode('{"message":{"content":"ok"},"done":true,"done_reason":"stop"}\n'));
      controller.close();
    },
  });
  let cancelled = false;
  body.cancel = async () => { cancelled = true; throw new Error('already closed'); };
  let sent = '';
  globalThis.fetch = async (_url, init) => {
    sent = String(init?.body);
    return new Response(body);
  };
  const model = new LlamaCppModel({ baseUrl: 'http://127.0.0.1:1', model: 'probe' });
  const result = await model.stream({ messages: [
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'lookup', arguments: {} }] },
    { role: 'tool', content: 'first', toolCallId: 'a' },
    { role: 'tool', content: 'second', toolCallId: 'unknown' },
  ], tools: [] }, { onText: () => undefined });
  assert.equal(result.text, 'ok');
  assert.equal(cancelled, true);
  const messages = (JSON.parse(sent) as { messages: { tool_name?: string }[] }).messages;
  assert.equal(messages[1]?.tool_name, 'lookup');
  assert.equal(messages[2]?.tool_name, undefined);
});

test('done:true 且流后续无字节：仍成功（不等待服务器关闭连接）', async () => {
  respondWith('{"message":{"content":"tail"},"done":true,"done_reason":"stop"}\n');
  const model = new LlamaCppModel({ baseUrl: 'http://127.0.0.1:1', model: 'probe' });
  const output = await model.stream(
    { messages: [{ role: 'user', content: 'hi' }], tools: [] },
    { onText: () => undefined },
  );
  assert.equal(output.text, 'tail');
});

test('后续片段显式 0 计数不得覆盖已累积的非零 usage', async () => {
  respondWith(
    '{"message":{"content":"a"},"done":false,"prompt_eval_count":3,"eval_count":2}\n' +
      '{"message":{"content":"b"},"done":true,"done_reason":"stop","prompt_eval_count":0,"eval_count":0}\n',
  );
  const model = new LlamaCppModel({ baseUrl: 'http://127.0.0.1:1', model: 'probe' });
  const output = await model.stream(
    { messages: [{ role: 'user', content: 'hi' }], tools: [] },
    { onText: () => undefined },
  );
  assert.equal(output.usage?.promptTokens, 3);
  assert.equal(output.usage?.completionTokens, 2);
});
