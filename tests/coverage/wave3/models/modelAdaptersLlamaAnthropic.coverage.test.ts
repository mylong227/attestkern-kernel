/**
 * 覆盖率补测（wave3 / models）：llama.cpp(Ollama) 与 Anthropic 两条适配器通路。
 *
 * 所有 fetch 走 `vi.stubGlobal` 注入桩，流式响应用 ReadableStream / SSE 文本构造，不真实出网。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type { ModelMessage, ModelRequest } from '../../../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../../../src/contracts/ports/model/model.ts';
import { AnthropicModel } from '../../../../src/kernel/adapters/model/anthropicModel.ts';
import { LlamaCppModel } from '../../../../src/kernel/adapters/model/llamaCppModel.ts';

interface CapturedCall {
  readonly input: string;
  readonly init: RequestInit | undefined;
}

const calls: CapturedCall[] = [];

/** 注入 fetch 桩：记录调用并返回 responder 构造的响应。 */
const stubFetch = (
  responder: (call: CapturedCall, index: number) => Response | Promise<Response>,
): void => {
  vi.stubGlobal(
    'fetch',
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const call: CapturedCall = { input: String(input), init };
      calls.push(call);
      return responder(call, calls.length - 1);
    },
  );
};

/** 从捕获的调用里取 JSON 请求体。 */
const bodyOf = (call: CapturedCall | undefined): Record<string, unknown> => {
  assert.ok(call !== undefined);
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>;
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const streamResponse = (chunks: readonly string[], contentType: string): Response => {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(encoder.encode(chunks.join('')));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': contentType } },
  );
};

const ndjsonResponse = (lines: readonly string[], tail = ''): Response =>
  streamResponse([...lines.map((line) => `${line}\n`), tail], 'application/x-ndjson');

const sseResponse = (frames: readonly string[]): Response =>
  streamResponse([`${frames.join('\n\n')}\n\n`], 'text/event-stream');

const requestOf = (messages: readonly ModelMessage[], extra: Partial<ModelRequest> = {}): ModelRequest => ({
  messages,
  tools: [],
  ...extra,
});

const userMessage = (content: string): ModelMessage => ({ role: 'user', content });

afterEach(() => {
  calls.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ------------------------------ LlamaCppModel ------------------------------

test('LlamaCppModel.generate：请求体序列化（图像/工具/推理/结构化/鉴权）与响应解析', async () => {
  stubFetch(() =>
    jsonResponse({
      message: {
        content: 'hi',
        tool_calls: [
          { function: { name: 'read', arguments: '{"path":"a.ts"}' } },
          { function: { name: 'write', arguments: { text: 'x' } } },
          { function: { name: 'remove', arguments: null } },
          { function: { name: 'fix', arguments: "{'a':1}" } },
          { function: { name: 'badargs', arguments: 'not-json' } },
        ],
      },
      done_reason: 'stop',
      prompt_eval_count: 3,
      eval_count: 2,
    }),
  );
  const model = new LlamaCppModel({
    baseUrl: 'http://model.test',
    model: 'local',
    apiKey: 'secret',
    requestTimeoutMs: 0,
  });
  const messages: ModelMessage[] = [
    { role: 'system', content: 'system prompt' },
    {
      role: 'user',
      content: 'look',
      images: [
        { data: 'data:image/png;base64,AAAA', mediaType: 'image/png' },
        { data: 'BBBB' },
        { url: 'data:image/jpeg;base64,CCCC' },
        { url: 'https://example.test/d.png' },
        {} as never,
        { data: 'data:nocomma' },
      ],
    },
    {
      role: 'assistant',
      content: 'calling',
      toolCalls: [{ id: 'call_1', name: 'read', arguments: { path: 'a.ts' } }],
    },
    { role: 'tool', content: 'file text', toolCallId: 'call_1' },
  ];
  const output = await model.generate(
    requestOf(messages, {
      tools: [
        {
          name: 'read',
          description: 'read a file',
          parameters: { type: 'object', properties: {} },
        },
      ],
      reasoningEffort: 'low',
      responseFormat: { kind: 'json-object' },
    }),
  );

  const body = bodyOf(calls[0]);
  assert.equal(model.name, 'local');
  assert.equal(body['model'], 'local');
  assert.equal(body['stream'], false);
  assert.equal(body['think'], true);
  assert.equal(body['format'], 'json');
  assert.deepEqual(body['tools'], [
    {
      type: 'function',
      function: {
        name: 'read',
        description: 'read a file',
        parameters: { type: 'object', properties: {} },
      },
    },
  ]);
  const wireMessages = body['messages'] as readonly Record<string, unknown>[];
  assert.equal(wireMessages.length, 4);
  assert.deepEqual(wireMessages[1]?.['images'], ['AAAA', 'BBBB', 'CCCC']);
  assert.deepEqual(wireMessages[2]?.['tool_calls'], [
    { function: { name: 'read', arguments: { path: 'a.ts' } } },
  ]);
  assert.equal(wireMessages[3]?.['tool_name'], 'read');
  assert.equal(
    (calls[0]?.init?.headers as Record<string, string> | undefined)?.['Authorization'],
    'Bearer secret',
  );
  assert.equal(output.text, 'hi');
  assert.equal(output.usage?.promptTokens, 3);
  assert.equal(output.usage?.completionTokens, 2);
  assert.equal(output.usage?.totalTokens, 5);
  assert.equal(output.finishReason, 'stop');
  assert.equal(output.toolCalls?.length, 5);
  assert.match(String(output.toolCalls?.[0]?.id), /^ollama-tool-[0-9a-z]+-[0-9a-f]{8}-[0-9a-f]{6}-0$/u);
  assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts' });
  assert.deepEqual(output.toolCalls?.[1]?.arguments, { text: 'x' });
  assert.deepEqual(output.toolCalls?.[2]?.arguments, {});
  assert.equal(output.toolCalls?.[3]?.repaired, true);
  assert.deepEqual(output.toolCalls?.[3]?.arguments, { a: 1 });
  assert.equal(output.toolCalls?.[4]?.parseError !== undefined, true);
});

test('LlamaCppModel.generate：无 toolCalls/usage 时字段省略；HTTP 错误与畸形响应结构化', async () => {
  stubFetch(() => jsonResponse({ message: { content: '' } }));
  const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'local' });
  const empty = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(empty.text, undefined);
  assert.equal(empty.usage, undefined);
  assert.equal(empty.toolCalls, undefined);
  assert.equal(empty.finishReason, undefined);

  stubFetch(() => jsonResponse({ error: { message: 'busy' } }, 429));
  await assert.rejects(
    () => model.generate(requestOf([userMessage('hi')])),
    (error: unknown) => error instanceof ModelCallError && error.status === 429 && error.retryable,
  );

  stubFetch(() => jsonResponse({ message: null }));
  await assert.rejects(
    () => model.generate(requestOf([userMessage('hi')])),
    (error: unknown) =>
      error instanceof ModelCallError && error.status === 200 && error.retryable === false,
  );
});

test('LlamaCppModel.stream：NDJSON 文本/工具合并/尾部分片/用量与结束原因', async () => {
  stubFetch(() =>
    ndjsonResponse(
      [
        '{"message":{"content":"hello"},"done":false,"prompt_eval_count":10,"eval_count":2}',
        '{"message":{"tool_calls":[{"index":0,"function":{"name":"read","arguments":"{\\"path\\":"}}]},"done":false}',
        '{"message":{"tool_calls":[{"index":0,"function":{"name":"read","arguments":"\\"a.ts\\"}"}}]},"done":false}',
        '{"message":{"tool_calls":[{"function":{"name":"write","arguments":{"x":1}}}]},"done":false}',
        '{"message":{"tool_calls":[{"function":{"name":"write","arguments":"{\\"y\\":2}"}}]},"done":false}',
        '{"message":{"tool_calls":[{"index":3,"function":{"name":"broken","arguments":"not-json"}}]},"done":false}',
        '{"message":{"content":""},"done":true,"done_reason":"stop","prompt_eval_count":0,"eval_count":0}',
      ],
      '{"message":{"content":"tail"}}',
    ),
  );
  const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'local' });
  const deltas: string[] = [];
  const toolDeltas: unknown[] = [];
  const output = await model.stream(requestOf([userMessage('hi')]), {
    onText: (text) => deltas.push(text),
    onToolInput: (delta) => toolDeltas.push(delta),
  });

  // EX-01 迟到分片（2027-01-02 行为变更）：`done:true` 之后的尾部帧是迟到数据，不投递、不入状态。
  // 旧期望把 done 之后的 "tail" 拼进正文——同一路径也会把 done 之后的 tool_calls 收成可执行调用。
  assert.equal(output.text, 'hello');
  assert.deepEqual(deltas, ['hello']);
  assert.equal(output.usage?.promptTokens, 10);
  assert.equal(output.usage?.completionTokens, 2);
  assert.equal(output.finishReason, 'stop');
  assert.equal(output.toolCalls?.length, 4);
  assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts' });
  // 2026-12-12 CR P2-8：无 index 的完整调用（对象形态）不得按函数名并进上一条同名调用。
  assert.deepEqual(output.toolCalls?.[1]?.arguments, { x: 1 });
  // 无 index 的未解析参数字符串没有同名「仍在累积」的槽位 ⇒ 新开一条（不再拼进第一条 write）。
  assert.deepEqual(output.toolCalls?.[2]?.arguments, { y: 2 });
  assert.equal(output.toolCalls?.[3]?.parseError !== undefined, true);
  assert.equal(new Set(output.toolCalls?.map((call) => call.id)).size, 4);
  assert.equal(toolDeltas.length, 0);
});

test('LlamaCppModel.stream：无响应体降级 generate；非法行/断流/超大行缓冲结构化失败', async () => {
  stubFetch((_call, index) =>
    index === 0
      ? new Response(null, { status: 200 })
      : jsonResponse({ message: { content: 'fallback' }, done: true }),
  );
  const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'local' });
  const fallback = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(fallback.text, 'fallback');
  assert.equal(calls.length, 2);

  stubFetch(() => ndjsonResponse(['not-json']));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );

  stubFetch(() => ndjsonResponse(['{"message":{"content":"partial"},"done":false}']));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) =>
      error instanceof ModelCallError && error.retryable === false && /不完整/u.test(error.message),
  );

  const oversized = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new Uint8Array(17 * 1024 * 1024).fill(0x61));
      controller.close();
    },
  });
  stubFetch(() => new Response(oversized, { status: 200 }));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );
});

test('LlamaCppModel.stream：失败前已解析 usage 仍随结构化错误回填', async () => {
  stubFetch(() =>
    ndjsonResponse([
      '{"message":{"content":"a"},"done":false,"prompt_eval_count":7,"eval_count":5}',
      '{"message":{"content":"b"},"done":false}',
      '{"broken"',
    ]),
  );
  const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'local' });
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.usage?.promptTokens === 7 &&
      error.usage.completionTokens === 5,
  );
});

test('LlamaCppModel.stream：空行/尾部分片工具调用/非法尾部/稀疏槽位/未闭合分片', async () => {
  stubFetch(() =>
    ndjsonResponse(['', '{"message":{"content":"x"},"done":true,"done_reason":"stop"}']),
  );
  const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'local' });
  const blank = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(blank.text, 'x');

  stubFetch(() =>
    ndjsonResponse(
      ['{"message":{"content":"body"},"done":true,"done_reason":"stop"}'],
      '{"message":{"tool_calls":[{"index":0,"function":{"name":"tailtool","arguments":{"a":1}}}]}}',
    ),
  );
  const tailTool = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(tailTool.text, 'body');
  // EX-01 迟到分片（2027-01-02 行为变更）：`done:true` 之后的工具调用不得成为可执行调用。
  assert.equal(tailTool.toolCalls, undefined);

  stubFetch(() =>
    ndjsonResponse(
      ['{"message":{"content":"body"},"done":true,"done_reason":"stop","prompt_eval_count":4}'],
      'oops',
    ),
  );
  const badTail = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(badTail.text, 'body');
  // R3-U8：只有 prompt_eval_count、缺 eval_count ⇒ 用量按「未上报」处理（不伪造 completion=0）。
  assert.equal(badTail.usage, undefined);

  stubFetch(() =>
    ndjsonResponse([
      '{"message":{"tool_calls":[{"index":2,"function":{"name":"gap","arguments":{"a":1}}}]},"done":false}',
      '{"message":{"tool_calls":[{"index":2,"function":{"name":"gap","arguments":{"b":2}}}]},"done":false}',
      '{"message":{"tool_calls":[{"index":4,"function":{"name":"empty","arguments":""}}]},"done":false}',
      '{"message":{"tool_calls":[{"index":5,"function":{"name":"repair","arguments":"{\'c\':3}"}}]},"done":false}',
      '{"message":{},"done":true,"done_reason":"tool_calls"}',
    ]),
  );
  const sparse = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(sparse.toolCalls?.length, 3);
  assert.equal(sparse.toolCalls?.[0]?.name, 'gap');
  assert.deepEqual(sparse.toolCalls?.[0]?.arguments, { b: 2 });
  assert.deepEqual(sparse.toolCalls?.[1]?.arguments, {});
  assert.equal(sparse.toolCalls?.[2]?.repaired, true);
  assert.deepEqual(sparse.toolCalls?.[2]?.arguments, { c: 3 });
});

test('LlamaCppModel：取消信号与裸 fetch 失败（无守卫）路径', async () => {
  const controller = new AbortController();
  stubFetch(() => jsonResponse({ message: { content: 'abort-aware' }, done: true }));
  const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'local' });
  const withSignal = await model.generate(
    requestOf([userMessage('hi')], { signal: controller.signal }),
  );
  assert.equal(withSignal.text, 'abort-aware');
  assert.ok(calls[0]?.init?.signal instanceof AbortSignal);

  stubFetch(() => {
    throw new Error('network down');
  });
  const unguarded = new LlamaCppModel({
    baseUrl: 'http://model.test',
    model: 'local',
    requestTimeoutMs: 0,
  });
  await assert.rejects(
    () => unguarded.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof Error && error.message === 'network down',
  );

  const broken = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.error(new Error('read failed'));
    },
  });
  stubFetch(() => new Response(broken, { status: 200 }));
  await assert.rejects(
    () => unguarded.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof Error && error.message === 'read failed',
  );
});

test('LlamaCppModel.stream：非 2xx 与空工具调用片段', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'nope' } }, 400));
  const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'local' });
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) =>
      error instanceof ModelCallError && error.status === 400 && error.retryable === false,
  );

  stubFetch(() =>
    ndjsonResponse([
      '{"message":{"tool_calls":[]},"done":true,"done_reason":"stop"}',
    ]),
  );
  const output = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(output.text, undefined);
  assert.equal(output.toolCalls, undefined);
  assert.equal(output.finishReason, 'stop');
});

// ------------------------------ AnthropicModel ------------------------------

test('AnthropicModel.generate：system/工具配对/图像附件/思考块/强制结构化工具', async () => {
  stubFetch(() =>
    jsonResponse({
      content: [
        { type: 'text', text: 'ok' },
        { type: 'thinking', thinking: 'think', signature: 'sig-1' },
        { type: 'thinking', signature: 'sig-2' },
        { type: 'tool_use', id: 'toolu_1', name: 'read', input: { path: 'a.ts' } },
        { type: 'tool_use', id: 'toolu_2', name: 'bad', input: null },
        { type: 'tool_use', id: 'toolu_3', name: 'forced', input: { done: true } },
      ],
      stop_reason: 'max_tokens',
      usage: {
        input_tokens: 10,
        output_tokens: 4,
        cache_creation_input_tokens: 3,
        cache_read_input_tokens: 5,
      },
    }),
  );
  const model = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'claude-test',
    maxTokens: 1024,
    requestTimeoutMs: 0,
  });
  const messages: ModelMessage[] = [
    { role: 'system', content: 'sys-a' },
    { role: 'system', content: 'sys-b' },
    {
      role: 'user',
      content: 'look',
      images: [
        { url: 'https://example.test/a.png' },
        { data: 'BBBB' },
        {} as never,
      ],
      files: [
        { name: 'i1.png', mediaType: 'image/png', url: 'https://example.test/i1.png' },
        { name: 'i2.png', mediaType: 'image/png', data: 'CCCC' },
        { name: 'i3.png', mediaType: 'image/png' },
        { name: 'doc.pdf', mediaType: 'application/pdf', data: 'DDDD' },
        { name: 'blob.bin', mediaType: 'application/octet-stream' },
        { name: 'note.txt', mediaType: 'text/plain', data: 'EEEE' },
      ],
    },
    { role: 'assistant', content: '', thinking: { text: 'plan', signature: 'sig-a' } },
    {
      role: 'assistant',
      content: 'call',
      toolCalls: [{ id: 'toolu_1', name: 'read', arguments: { path: 'a.ts' } }],
    },
    { role: 'tool', content: '', toolCallId: 'toolu_1' },
    { role: 'tool', content: 'no id result' },
    { role: 'system', content: 'tail system' },
  ];
  const output = await model.generate(
    requestOf(messages, {
      tools: [{ name: 'read', description: 'read', parameters: { type: 'object' } }],
      reasoningEffort: 'high',
      maxOutputTokens: 2000,
      responseFormat: { kind: 'json-schema', name: 'forced', schema: { type: 'object' } },
    }),
  );

  const body = bodyOf(calls[0]);
  assert.equal(model.name, 'claude-test');
  assert.equal(body['model'], 'claude-test');
  assert.equal(body['max_tokens'], 17_408);
  assert.deepEqual(body['thinking'], { type: 'enabled', budget_tokens: 16_384 });
  assert.deepEqual(body['system'], [
    { type: 'text', text: 'sys-a\nsys-b', cache_control: { type: 'ephemeral' } },
  ]);
  assert.deepEqual(body['tool_choice'], { type: 'tool', name: 'forced' });
  const wireTools = body['tools'] as readonly Record<string, unknown>[];
  assert.equal(wireTools.length, 2);
  assert.equal(wireTools[1]?.['name'], 'forced');
  const wireMessages = body['messages'] as readonly Record<string, unknown>[];
  const userBlocks = wireMessages[0]?.['content'] as readonly Record<string, unknown>[];
  assert.equal(userBlocks[0]?.['type'], 'text');
  assert.deepEqual(userBlocks[1], {
    type: 'image',
    source: { type: 'url', url: 'https://example.test/a.png' },
  });
  assert.deepEqual(userBlocks[2], {
    type: 'image',
    source: { type: 'base64', media_type: 'application/octet-stream', data: 'BBBB' },
  });
  assert.equal(userBlocks[3]?.['type'], 'text');
  assert.deepEqual(userBlocks[4], {
    type: 'image',
    source: { type: 'url', url: 'https://example.test/i1.png' },
  });
  assert.deepEqual(userBlocks[5], {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: 'CCCC' },
  });
  assert.match(String(userBlocks[6]?.['text']), /附件不可用/u);
  assert.deepEqual(userBlocks[7], {
    type: 'document',
    source: { type: 'base64', media_type: 'application/pdf', data: 'DDDD' },
  });
  assert.match(String(userBlocks[8]?.['text']), /附件不可用/u);
  assert.match(String(userBlocks[9]?.['text']), /\[附件\]/u);

  const thinkingBlocks = wireMessages[1]?.['content'] as readonly Record<string, unknown>[];
  assert.deepEqual(thinkingBlocks, [
    { type: 'thinking', thinking: 'plan', signature: 'sig-a' },
  ]);
  const assistantBlocks = wireMessages[2]?.['content'] as readonly Record<string, unknown>[];
  assert.equal(assistantBlocks[1]?.['type'], 'tool_use');
  const toolResult = wireMessages[3]?.['content'] as readonly Record<string, unknown>[];
  assert.deepEqual(toolResult, [
    { type: 'tool_result', tool_use_id: 'toolu_1', content: '(无输出)' },
  ]);
  const missingId = wireMessages[4]?.['content'] as readonly Record<string, unknown>[];
  assert.match(String(missingId[0]?.['text']), /缺少 tool_call_id/u);
  assert.equal(wireMessages[5]?.['role'], 'user');

  assert.equal(output.text, 'ok{"done":true}');
  assert.equal(output.reasoning, 'think');
  assert.deepEqual(output.thinking, { text: 'think', signature: 'sig-2' });
  assert.equal(output.reasoningSignature, 'sig-2');
  assert.equal(output.toolCalls?.length, 2);
  assert.equal(output.toolCalls?.[1]?.parseError !== undefined, true);
  assert.equal(output.usage?.promptTokens, 18);
  assert.equal(output.usage?.completionTokens, 4);
  assert.equal(output.usage?.totalTokens, 22);
  assert.equal(output.usage?.cachedPromptTokens, 5);
  assert.equal(output.usage?.cacheCreationPromptTokens, 3);
  assert.equal(output.usage?.cacheWritePromptTokens, 3);
  assert.equal(output.finishReason, 'length');
});

test('AnthropicModel.generate：无 system/无工具/无 usage 的纯文本路径与结构化错误', async () => {
  stubFetch(() => jsonResponse({ content: [{ type: 'text', text: 'plain' }] }));
  const model = new AnthropicModel({
    baseUrl: 'http://model.test/',
    apiKey: 'key',
    model: 'claude-test',
    requestTimeoutMs: 0,
  });
  const output = await model.generate(
    requestOf([{ role: 'assistant', content: '' }, { role: 'user', content: 'hi' }], {
      maxOutputTokens: 500,
    }),
  );
  const body = bodyOf(calls[0]);
  assert.equal(body['max_tokens'], 500);
  assert.equal(body['system'], undefined);
  assert.deepEqual(body['tools'], []);
  assert.equal(body['tool_choice'], undefined);
  assert.equal(output.text, 'plain');
  assert.equal(output.thinking, undefined);
  assert.equal(output.usage, undefined);
  assert.equal(output.finishReason, undefined);

  stubFetch(() => jsonResponse({ content: [] }));
  await assert.rejects(
    () => model.generate(requestOf([userMessage('hi')])),
    (error: unknown) =>
      error instanceof ModelCallError && error.status === 200 && error.retryable === false,
  );

  stubFetch(() =>
    jsonResponse(
      { error: { message: 'This model maximum context length is 8192 tokens' } },
      400,
    ),
  );
  await assert.rejects(
    () => model.generate(requestOf([userMessage('hi')])),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.status === 400 &&
      /maximum context length/u.test(error.responseBody ?? ''),
  );
});

test('AnthropicModel.stream：SSE 文本/思考/工具/强制结构化/用量/完成标记', async () => {
  stubFetch(() =>
    sseResponse([
      'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_creation_input_tokens":2,"cache_read_input_tokens":3}}}',
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"read"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"a.ts\\"}"}}',
      'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","name":"write"}}',
      'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_3","name":"structured_output"}}',
      'data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"ok\\":true}"}}',
      'data: {"type":"content_block_delta","index":3,"delta":{"type":"text_delta","text":"hello"}}',
      'data: {"type":"content_block_delta","index":3,"delta":{"type":"thinking_delta","thinking":"think"}}',
      'data: {"type":"content_block_delta","index":3,"delta":{"type":"signature_delta","signature":"sig"}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}',
      'data: {"type":"message_stop"}',
      'data: [DONE]',
    ]),
  );
  const model = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'claude-test',
    requestTimeoutMs: 0,
  });
  const deltas: string[] = [];
  const toolDeltas: unknown[] = [];
  const output = await model.stream(
    requestOf([userMessage('hi')], { responseFormat: { kind: 'json-object' } }),
    {
      onText: (text) => deltas.push(text),
      onToolInput: (delta) => toolDeltas.push(delta),
    },
  );

  assert.deepEqual(deltas, ['hello']);
  assert.equal(output.text, 'hello{"ok":true}');
  assert.equal(output.reasoning, 'think');
  assert.deepEqual(output.thinking, { text: 'think', signature: 'sig' });
  assert.equal(output.reasoningSignature, 'sig');
  assert.equal(output.finishReason, 'stop');
  assert.equal(output.toolCalls?.length, 2);
  assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts' });
  assert.equal(output.toolCalls?.[0]?.id, 'toolu_1');
  assert.equal(output.toolCalls?.[1]?.name, 'write');
  assert.match(output.toolCalls?.[1]?.id ?? '', /^anthropic-tool-/u);
  // R3-U3：该 tool_use 块没有 input_json_delta ⇒ 参数为空串，按「无参数」窄化为 {}（不再判解析失败）。
  assert.equal(output.toolCalls?.[1]?.parseError, undefined);
  assert.deepEqual(output.toolCalls?.[1]?.arguments, {});
  assert.equal(output.usage?.promptTokens, 15);
  assert.equal(output.usage?.completionTokens, 7);
  assert.equal(output.usage?.cachedPromptTokens, 3);
  assert.equal(toolDeltas.length, 6);
  assert.equal(calls.length, 1);
});

test('AnthropicModel.stream：无响应体降级；流中错误保留 usage；断流失败；非 2xx', async () => {
  stubFetch((_call, index) =>
    index === 0
      ? new Response(null, { status: 200 })
      : jsonResponse({ content: [{ type: 'text', text: 'generated' }] }),
  );
  const model = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'claude-test',
    requestTimeoutMs: 0,
  });
  const fallback = await model.stream(requestOf([userMessage('hi')]), {
    onText: () => undefined,
  });
  assert.equal(fallback.text, 'generated');

  stubFetch(() =>
    sseResponse([
      'data: {"type":"message_start","message":{"usage":{"input_tokens":10}}}',
      'data: {"type":"error","error":{"type":"overloaded_error","message":"busy"}}',
    ]),
  );
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.status === 529 &&
      error.retryable &&
      error.usage?.promptTokens === 10,
  );

  stubFetch(() => sseResponse(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}']));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) =>
      error instanceof ModelCallError && error.retryable === false && /不完整/u.test(error.message),
  );

  stubFetch(() => jsonResponse({ error: { message: 'down' } }, 503));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.status === 503 && error.retryable,
  );
});

test('AnthropicModel.generate：签名-only 思考块/非对象 input/强制工具 null input/未知结束原因', async () => {
  stubFetch(() =>
    jsonResponse({
      content: [
        { type: 'thinking', thinking: 'no-sig' },
        { type: 'tool_use', id: 't1', name: 'plain', input: 'not-an-object' },
        { type: 'tool_use', id: 't2', name: 'forced', input: null },
      ],
      stop_reason: 'pause',
    }),
  );
  const model = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'claude-test',
    requestTimeoutMs: 0,
  });
  const output = await model.generate(
    requestOf([userMessage('hi')], {
      reasoningEffort: 'high',
      responseFormat: { kind: 'json-schema', name: 'forced', schema: { type: 'object' } },
    }),
  );
  assert.equal(bodyOf(calls[0])['max_tokens'], 17_408);
  assert.deepEqual(output.thinking, { text: 'no-sig' });
  assert.equal(output.usage, undefined);
  assert.equal(output.finishReason, 'pause');
  assert.equal(output.text, '{}');
  assert.equal(output.toolCalls?.length, 1);
  assert.match(output.toolCalls?.[0]?.parseError ?? '', /不是对象/u);

  stubFetch(() =>
    jsonResponse({ content: [{ type: 'thinking', signature: 'signature-only' }] }),
  );
  const signed = await model.generate(requestOf([userMessage('hi')]));
  assert.deepEqual(signed.thinking, { signature: 'signature-only' });
  assert.equal(signed.reasoningSignature, 'signature-only');
  assert.equal(signed.reasoning, undefined);
});

test('AnthropicModel.stream：缺省字段/无名工具块/可修复参数/无 stop_reason 完成', async () => {
  stubFetch(() =>
    sseResponse([
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"fix"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\'a\':1}"}}',
      'data: {"type":"message_stop"}',
    ]),
  );
  const model = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'claude-test',
    requestTimeoutMs: 0,
  });
  const repaired = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(repaired.toolCalls?.[0]?.repaired, true);
  assert.deepEqual(repaired.toolCalls?.[0]?.arguments, { a: 1 });
  assert.equal(repaired.finishReason, undefined);

  stubFetch(() =>
    sseResponse([
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta"}}',
      'data: {"type":"message_delta","delta":{}}',
      'data: {"type":"message_stop"}',
    ]),
  );
  const empty = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(empty.toolCalls, undefined);
  assert.equal(empty.text, undefined);
  assert.equal(empty.reasoning, undefined);
  assert.equal(empty.thinking, undefined);
  assert.equal(empty.finishReason, undefined);

  stubFetch(() => sseResponse(['data: {"type":"error"}']));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.status === 500,
  );
});

test('AnthropicModel：裸 fetch 失败（无守卫）与取消信号透传', async () => {
  const controller = new AbortController();
  stubFetch(() =>
    jsonResponse({
      content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  );
  const model = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'claude-test',
  });
  const output = await model.generate(
    requestOf([userMessage('hi')], { signal: controller.signal }),
  );
  assert.equal(output.text, 'ok');
  assert.ok(calls[0]?.init?.signal instanceof AbortSignal);

  stubFetch(() => {
    throw new Error('socket closed');
  });
  const unguarded = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'claude-test',
    requestTimeoutMs: 0,
  });
  await assert.rejects(
    () => unguarded.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof Error && error.message === 'socket closed',
  );

  const broken = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.error(new Error('sse read failed'));
    },
  });
  stubFetch(() => new Response(broken, { status: 200 }));
  await assert.rejects(
    () => unguarded.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof Error && error.message === 'sse read failed',
  );
});

test('AnthropicModel.stream：非工具 content_block_start 与空 signature/thinking 分支', async () => {
  stubFetch(() =>
    sseResponse([
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":""}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":""}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}',
      'data: {"type":"message_stop"}',
    ]),
  );
  const model = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'claude-test',
    requestTimeoutMs: 0,
  });
  const output = await model.stream(requestOf([userMessage('hi')]), {
    onText: () => undefined,
  });
  assert.equal(output.text, undefined);
  assert.equal(output.reasoning, undefined);
  assert.equal(output.thinking, undefined);
  assert.equal(output.reasoningSignature, undefined);
  assert.equal(output.finishReason, 'length');
});
