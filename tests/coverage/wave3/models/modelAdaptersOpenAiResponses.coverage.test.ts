/**
 * 覆盖率补测（wave3 / models）：OpenAI 兼容 chat/completions 与 OpenAI Responses 两条适配器通路。
 *
 * 所有 fetch 走 `vi.stubGlobal` 注入桩；SSE 用 ReadableStream 桩构造。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type { ModelMessage, ModelRequest } from '../../../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../../../src/contracts/ports/model/model.ts';
import { OpenAiCompatibleModel } from '../../../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ResponsesModel } from '../../../../src/kernel/adapters/model/responsesModel.ts';

interface CapturedCall {
  readonly input: string;
  readonly init: RequestInit | undefined;
}

const calls: CapturedCall[] = [];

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

const bodyOf = (call: CapturedCall | undefined): Record<string, unknown> => {
  assert.ok(call !== undefined);
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>;
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const sseResponse = (frames: readonly string[]): Response => {
  const text = `${frames.join('\n\n')}\n\n`;
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(encoder.encode(text));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
};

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

// --------------------------- OpenAiCompatibleModel ---------------------------

test('OpenAiCompatibleModel.generate：请求体（工具/图像/附件/推理/温度/上限/结构化）与响应解析', async () => {
  stubFetch(() =>
    jsonResponse({
      choices: [
        {
          message: {
            content: 'hello',
            reasoning_content: 'think',
            tool_calls: [
              { id: 'call_1', function: { name: 'read', arguments: '{"p":1}' } },
              { function: { name: 'noid', arguments: '{"q":2}' } },
              { id: 'call_3', function: { name: 'bad', arguments: 'not-json' } },
              { id: 'call_4', function: { name: 'fix', arguments: "{'x':1}" } },
            ],
          },
          finish_reason: 'length',
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 2,
        total_tokens: 12,
        prompt_tokens_details: { cached_tokens: 3 },
      },
    }),
  );
  const model = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
    requestTimeoutMs: 0,
  });
  const messages: ModelMessage[] = [
    { role: 'system', content: 'sys' },
    {
      role: 'user',
      content: 'look',
      images: [
        { url: 'https://example.test/a.png' },
        { data: 'AAAA' },
        {} as never,
      ],
      files: [
        { name: 'i.png', mediaType: 'image/png', url: 'https://example.test/i.png' },
        { name: 'j.png', mediaType: 'image/png', data: 'BBBB' },
        { name: 'k.png', mediaType: 'image/png' },
        { name: 'doc.pdf', mediaType: 'application/pdf', data: 'CCCC' },
      ],
    },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call_1', name: 'read', arguments: { p: 1 } }],
    },
    { role: 'tool', content: 'result', toolCallId: 'call_1' },
    { role: 'assistant', content: 'plain', thinking: { text: 'think' } },
    { role: 'system', content: 'tail' },
  ];
  const output = await model.generate(
    requestOf(messages, {
      tools: [{ name: 'read', description: 'read', parameters: { type: 'object' } }],
      reasoningEffort: 'high',
      temperature: 0,
      maxOutputTokens: 12.9,
      responseFormat: { kind: 'json-schema', name: 'out', schema: { type: 'object' }, strict: true },
    }),
  );

  const body = bodyOf(calls[0]);
  assert.equal(model.name, 'openai-test');
  assert.equal(model.requestTimeoutMs, 0);
  assert.equal(calls[0]?.input, 'http://model.test/chat/completions');
  assert.equal(body['model'], 'openai-test');
  assert.deepEqual(body['tools'], [
    {
      type: 'function',
      function: { name: 'read', description: 'read', parameters: { type: 'object' } },
    },
  ]);
  assert.equal(body['reasoning_effort'], 'high');
  assert.equal(body['temperature'], 0);
  assert.equal(body['max_tokens'], 12);
  assert.deepEqual(body['response_format'], {
    type: 'json_schema',
    json_schema: { name: 'out', schema: { type: 'object' }, strict: true },
  });
  assert.equal(
    (calls[0]?.init?.headers as Record<string, string> | undefined)?.['Authorization'],
    'Bearer key',
  );
  const wireMessages = body['messages'] as readonly Record<string, unknown>[];
  assert.equal(wireMessages.length, 6);
  assert.equal(wireMessages[0]?.['content'], 'sys');
  const userParts = wireMessages[1]?.['content'] as readonly Record<string, unknown>[];
  assert.equal(userParts.length, 8);
  assert.deepEqual(userParts[0], { type: 'text', text: 'look' });
  assert.deepEqual(userParts[1], {
    type: 'image_url',
    image_url: { url: 'https://example.test/a.png' },
  });
  assert.deepEqual(userParts[2], {
    type: 'image_url',
    image_url: { url: 'data:application/octet-stream;base64,AAAA' },
  });
  assert.match(String(userParts[3]?.['text']), /图片不可用/u);
  assert.deepEqual(userParts[4], {
    type: 'image_url',
    image_url: { url: 'https://example.test/i.png' },
  });
  assert.deepEqual(userParts[5], {
    type: 'image_url',
    image_url: { url: 'data:image/png;base64,BBBB' },
  });
  assert.match(String(userParts[6]?.['text']), /附件不可用/u);
  assert.match(String(userParts[7]?.['text']), /\[附件\] doc.pdf/u);
  assert.equal(wireMessages[2]?.['content'], null);
  assert.equal(wireMessages[2]?.['reasoning_content'], '');
  const wireToolCalls = wireMessages[2]?.['tool_calls'] as readonly Record<string, unknown>[];
  assert.deepEqual(wireToolCalls[0], {
    id: 'call_1',
    type: 'function',
    function: { name: 'read', arguments: '{"p":1}' },
  });
  assert.equal(wireMessages[3]?.['tool_call_id'], 'call_1');
  assert.equal(wireMessages[4]?.['reasoning_content'], 'think');
  assert.equal(wireMessages[5]?.['role'], 'system');

  assert.equal(output.text, 'hello');
  assert.equal(output.reasoning, 'think');
  assert.deepEqual(output.thinking, { text: 'think' });
  assert.equal(output.finishReason, 'length');
  assert.equal(output.usage?.promptTokens, 10);
  assert.equal(output.usage?.completionTokens, 2);
  assert.equal(output.usage?.totalTokens, 12);
  assert.equal(output.usage?.cachedPromptTokens, 3);
  assert.equal(output.toolCalls?.length, 4);
  assert.equal(output.toolCalls?.[0]?.id, 'call_1');
  assert.ok((output.toolCalls?.[1]?.id ?? '').startsWith('openai-tool-'));
  assert.equal(output.toolCalls?.[2]?.parseError !== undefined, true);
  assert.equal(output.toolCalls?.[3]?.repaired, true);
  assert.deepEqual(output.toolCalls?.[3]?.arguments, { x: 1 });
});

test('OpenAiCompatibleModel.generate：纯文本/空字段/部分 usage/形状与 HTTP 错误', async () => {
  stubFetch(() =>
    jsonResponse({
      choices: [{ message: { content: '', reasoning_content: '' }, finish_reason: 'stop' }],
    }),
  );
  const model = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
  });
  const plain = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(plain.text, undefined);
  assert.equal(plain.reasoning, undefined);
  assert.equal(plain.thinking, undefined);
  assert.equal(plain.usage, undefined);
  assert.equal(plain.toolCalls, undefined);
  assert.equal(plain.finishReason, 'stop');
  assert.equal(bodyOf(calls[0])['tools'], undefined);
  assert.equal(bodyOf(calls[0])['reasoning_effort'], undefined);
  assert.equal(bodyOf(calls[0])['temperature'], undefined);
  assert.equal(bodyOf(calls[0])['max_tokens'], undefined);
  assert.equal(bodyOf(calls[0])['response_format'], undefined);

  stubFetch(() =>
    jsonResponse({
      choices: [{ message: { content: 'partial usage' } }],
      usage: { prompt_tokens: 5 },
    }),
  );
  const partial = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(partial.usage, undefined);
  assert.equal(partial.finishReason, undefined);

  for (const malformed of [{}, { choices: [] }, { choices: [{}] }, { choices: [null] }]) {
    stubFetch(() => jsonResponse(malformed));
    await assert.rejects(
      () => model.generate(requestOf([userMessage('hi')])),
      (error: unknown) =>
        error instanceof ModelCallError && error.status === 200 && error.retryable === false,
    );
  }

  stubFetch(() =>
    jsonResponse({ error: { message: 'maximum context length is 8192 tokens' } }, 400),
  );
  await assert.rejects(
    () => model.generate(requestOf([userMessage('hi')])),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.status === 400 &&
      /maximum context length/u.test(error.responseBody ?? ''),
  );
});

test('OpenAiCompatibleModel.stream：SSE 文本/推理/工具槽位/usage/完成标记', async () => {
  stubFetch(() =>
    sseResponse([
      'data: {"choices":[{"delta":{"content":"hel","reasoning_content":"th"}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read","arguments":"{\\"a\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read","arguments":"1}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_2","function":{"name":"write","arguments":"{\\"b\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_2","function":{"name":"write","arguments":"2}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"noindex","arguments":"{}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_4","function":{"name":"byid","arguments":"{\\"d\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_4","function":{"arguments":"4}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1000000,"id":"huge","function":{"name":"huge","arguments":"{}"}}]}}]}',
      'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"tool_calls"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12,"prompt_cache_hit_tokens":4}}',
      'data: [DONE]',
    ]),
  );
  const model = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
    requestTimeoutMs: 0,
  });
  const deltas: string[] = [];
  const toolDeltas: unknown[] = [];
  const output = await model.stream(requestOf([userMessage('hi')]), {
    onText: (text) => deltas.push(text),
    onToolInput: (delta) => toolDeltas.push(delta),
  });

  assert.deepEqual(deltas, ['hel', 'lo']);
  assert.equal(output.text, 'hello');
  assert.equal(output.reasoning, 'th');
  assert.deepEqual(output.thinking, { text: 'th' });
  assert.equal(output.finishReason, 'tool_calls');
  assert.equal(output.usage?.totalTokens, 12);
  assert.equal(output.usage?.cachedPromptTokens, 4);
  assert.equal(output.toolCalls?.length, 5);
  assert.equal(output.toolCalls?.[0]?.id, 'call_1');
  assert.deepEqual(output.toolCalls?.[0]?.arguments, { a: 1 });
  assert.equal(output.toolCalls?.[1]?.id, 'call_2');
  assert.deepEqual(output.toolCalls?.[1]?.arguments, { b: 2 });
  assert.ok((output.toolCalls?.[2]?.id ?? '').startsWith('stream-tool-'));
  assert.equal(output.toolCalls?.[3]?.id, 'call_4');
  assert.deepEqual(output.toolCalls?.[3]?.arguments, { d: 4 });
  assert.equal(output.toolCalls?.[4]?.id, 'huge');
  assert.equal(toolDeltas.length, 8);
});

test('OpenAiCompatibleModel.stream：错误帧/断流/空体降级/非 2xx/无文本', async () => {
  stubFetch(() =>
    sseResponse([
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
      'data: {"error":{"code":"invalid_request_error","message":"bad request"}}',
      'data: {"choices":[{"delta":{"content":"不得转发"}}]}',
      'data: [DONE]',
    ]),
  );
  const model = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
    requestTimeoutMs: 0,
  });
  const emitted: string[] = [];
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: (text) => emitted.push(text) }),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.status === 400 &&
      error.usage?.totalTokens === 12,
  );
  assert.deepEqual(emitted, []);

  stubFetch(() => sseResponse(['data: {"choices":[{"delta":{"content":"partial"}}]}']));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) =>
      error instanceof ModelCallError && error.retryable === false && /不完整/u.test(error.message),
  );

  let fallbackStep = 0;
  stubFetch(() =>
    fallbackStep++ === 0
      ? new Response(null, { status: 200 })
      : jsonResponse({ choices: [{ message: { content: 'generated' } }] }),
  );
  const fallback = await model.stream(requestOf([userMessage('hi')]), {
    onText: () => undefined,
  });
  assert.equal(fallback.text, 'generated');

  stubFetch(() => jsonResponse({ error: { message: 'down' } }, 503));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.status === 503 && error.retryable,
  );

  stubFetch(() => sseResponse(['data: {"choices":[{"delta":{}}]}', 'data: [DONE]']));
  const noText = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(noText.text, undefined);
  assert.equal(noText.reasoning, undefined);
  assert.equal(noText.thinking, undefined);
  assert.equal(noText.toolCalls, undefined);
  assert.equal(noText.usage, undefined);
  assert.equal(noText.finishReason, undefined);
});

test('OpenAiCompatibleModel：消息线体边界（空 content/遗留 reasoning/undefined arguments/纯附件）', async () => {
  stubFetch(() => jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
  const model = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
    requestTimeoutMs: 0,
  });
  const messages: ModelMessage[] = [
    {
      role: 'assistant',
      content: 'text',
      reasoningContent: 'legacy',
      toolCalls: [
        {
          id: 'c1',
          name: 'tool',
          arguments: undefined as unknown as Record<string, unknown>,
        },
      ],
    },
    { role: 'tool', content: 'result', toolCallId: 'c1' },
    { role: 'assistant', content: 'no reasoning' },
    {
      role: 'user',
      content: 'files only',
      images: [{ data: 'DDDD', mediaType: 'image/png' }],
      files: [
        { name: 'f.txt', mediaType: 'text/plain', data: 'X' },
        { name: 'g.png', mediaType: 'image/png', url: 'https://example.test/g.png' },
      ],
    },
    {
      role: 'user',
      content: 'files only no images',
      files: [{ name: 'plain.txt', mediaType: 'text/plain', data: 'Z' }],
    },
  ];
  await model.generate(requestOf(messages, { reasoningEffort: 'low' }));
  const wire = bodyOf(calls[0])['messages'] as readonly Record<string, unknown>[];
  assert.equal(wire[0]?.['content'], 'text');
  assert.equal(wire[0]?.['reasoning_content'], 'legacy');
  const toolCalls = wire[0]?.['tool_calls'] as readonly Record<string, unknown>[];
  assert.deepEqual(toolCalls[0]?.['function'], { name: 'tool', arguments: '{}' });
  assert.equal(wire[2]?.['reasoning_content'], '');
  assert.deepEqual(wire[3]?.['content'], [
    { type: 'text', text: 'files only' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,DDDD' } },
    { type: 'image_url', image_url: { url: 'https://example.test/g.png' } },
    { type: 'text', text: '[附件] f.txt（text/plain）' },
  ]);
  assert.deepEqual(wire[4]?.['content'], [
    { type: 'text', text: 'files only no images' },
    { type: 'text', text: '[附件] plain.txt（text/plain）' },
  ]);
});

test('OpenAiCompatibleModel.stream：无 index/id 的槽位回退/空名/可修复参数/错误帧缺省值', async () => {
  stubFetch(() =>
    sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"first","arguments":"{}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"{}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"id":"c2","function":{"arguments":"{\'a\':1}"}}]}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      'data: [DONE]',
    ]),
  );
  const model = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
    requestTimeoutMs: 0,
  });
  const output = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(output.toolCalls?.length, 2);
  assert.equal(output.toolCalls?.[0]?.name, 'first');
  assert.equal(output.toolCalls?.[0]?.parseError !== undefined, true);
  assert.equal(output.toolCalls?.[1]?.name, '');
  assert.equal(output.toolCalls?.[1]?.repaired, true);
  assert.deepEqual(output.toolCalls?.[1]?.arguments, { a: 1 });

  stubFetch(() =>
    sseResponse([
      'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}',
      'data: {"error":{}}',
      'data: [DONE]',
    ]),
  );
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) =>
      error instanceof ModelCallError && error.status === 500 && /unknown/u.test(error.message),
  );
});

test('OpenAiCompatibleModel：取消信号透传与裸读取错误（无守卫）', async () => {
  const controller = new AbortController();
  stubFetch(() => jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
  const model = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
  });
  const output = await model.generate(requestOf([userMessage('hi')], { signal: controller.signal }));
  assert.equal(output.text, 'ok');
  assert.ok(calls[0]?.init?.signal instanceof AbortSignal);

  const broken = new ReadableStream<Uint8Array>({
    start: (streamController) => {
      streamController.error(new Error('read failed'));
    },
  });
  stubFetch(() => new Response(broken, { status: 200 }));
  const unguarded = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
    requestTimeoutMs: 0,
  });
  await assert.rejects(
    () => unguarded.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof Error && error.message === 'read failed',
  );

  const aborted = new AbortController();
  aborted.abort();
  const brokenAgain = new ReadableStream<Uint8Array>({
    start: (streamController) => {
      streamController.error(new Error('read failed'));
    },
  });
  stubFetch(() => new Response(brokenAgain, { status: 200 }));
  await assert.rejects(
    () =>
      unguarded.stream(requestOf([userMessage('hi')], { signal: aborted.signal }), {
        onText: () => undefined,
      }),
    (error: unknown) => error instanceof Error && error.message === 'read failed',
  );
});

// ------------------------------- ResponsesModel -------------------------------

test('ResponsesModel.generate：请求体（instructions/工具/推理/结构化）与输出解析', async () => {
  stubFetch(() =>
    jsonResponse({
      id: 'resp_1',
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'think' }] },
        { type: 'reasoning' },
        { type: 'message', content: [{ type: 'output_text', text: 'hel' }, { type: 'output_text', text: 'lo' }] },
        { type: 'message' },
        { type: 'function_call', call_id: 'call_1', name: 'read', arguments: '{"a":1}' },
        { type: 'function_call', name: 'noid', arguments: '' },
        { type: 'function_call', call_id: 'call_3', name: 'bad', arguments: 'not-json' },
        { type: 'function_call', call_id: 'call_4', name: 'fix', arguments: "{'x':1}" },
        { type: 'function_call', call_id: 'call_5', name: 'noargs' },
        { type: 'function_call', call_id: 'call_6' },
      ],
      usage: {
        input_tokens: 10,
        output_tokens: 2,
        total_tokens: 12,
        input_tokens_details: { cached_tokens: 3 },
      },
    }),
  );
  const model = new ResponsesModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'responses-test',
    requestTimeoutMs: 0,
    store: true,
    previousResponseId: 'resp_prev',
  });
  assert.equal(model.responseId(), 'resp_prev');
  const messages: ModelMessage[] = [
    { role: 'system', content: 'sys-a' },
    { role: 'system', content: 'sys-b' },
    {
      role: 'user',
      content: 'look',
      images: [{ data: 'AAAA' }],
      files: [{ name: 'a.txt', mediaType: 'text/plain', data: 'BBBB' }],
    },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call_1', name: 'read', arguments: { a: 1 } }],
    },
    { role: 'tool', content: 'result', toolCallId: 'call_1' },
    { role: 'tool', content: 'orphan result' },
    { role: 'system', content: 'tail system' },
  ];
  const output = await model.generate(
    requestOf(messages, {
      tools: [{ name: 'read', description: 'read', parameters: { type: 'object' } }],
      maxOutputTokens: 128,
      reasoningEffort: 'medium',
      responseFormat: { kind: 'json-object' },
    }),
  );

  const body = bodyOf(calls[0]);
  assert.equal(model.name, 'responses-test');
  assert.equal(calls[0]?.input, 'http://model.test/responses');
  assert.equal(body['model'], 'responses-test');
  assert.equal(body['stream'], false);
  assert.equal(body['store'], true);
  assert.equal(body['max_output_tokens'], 128);
  assert.equal(body['instructions'], 'sys-a\n\nsys-b');
  assert.deepEqual(body['reasoning'], { effort: 'medium' });
  assert.deepEqual(body['text'], { format: { type: 'json_object' } });
  assert.deepEqual(body['tools'], [
    {
      type: 'function',
      name: 'read',
      description: 'read',
      parameters: { type: 'object' },
    },
  ]);
  const input = body['input'] as readonly Record<string, unknown>[];
  assert.deepEqual(input[0], { role: 'user', content: 'look' });
  assert.deepEqual(input[1], {
    type: 'function_call',
    call_id: 'call_1',
    name: 'read',
    arguments: '{"a":1}',
  });
  assert.deepEqual(input[2], {
    type: 'function_call_output',
    call_id: 'call_1',
    output: 'result',
  });
  assert.deepEqual(input[3], { role: 'user', content: 'orphan result' });
  assert.deepEqual(input[4], { role: 'system', content: 'tail system' });

  assert.equal(output.text, 'hello');
  assert.equal(output.reasoning, 'think');
  assert.equal(output.finishReason, 'length');
  assert.equal(output.usage?.promptTokens, 10);
  assert.equal(output.usage?.completionTokens, 2);
  assert.equal(output.usage?.totalTokens, 12);
  assert.equal(output.usage?.cachedPromptTokens, 3);
  assert.equal(output.toolCalls?.length, 5);
  assert.equal(output.toolCalls?.[0]?.id, 'call_1');
  assert.ok((output.toolCalls?.[1]?.id ?? '').startsWith('responses-tool-'));
  assert.equal(output.toolCalls?.[2]?.parseError !== undefined, true);
  assert.equal(output.toolCalls?.[3]?.repaired, true);
  assert.deepEqual(output.toolCalls?.[4]?.arguments, {});
  assert.equal(model.responseId(), 'resp_1');
  model.reset();
  assert.equal(model.responseId(), 'resp_prev');
});

test('ResponsesModel.generate：assistant 文本与工具调用拆成多个 input 项', async () => {
  stubFetch(() =>
    jsonResponse({ id: 'r-split', status: 'completed', output: [{ type: 'message', content: [] }] }),
  );
  const model = new ResponsesModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'responses-test',
    requestTimeoutMs: 0,
  });
  await model.generate(
    requestOf([
      {
        role: 'assistant',
        content: 'note',
        toolCalls: [{ id: 'call_9', name: 'x', arguments: { a: 1 } }],
      },
      { role: 'assistant', content: 'plain' },
      { role: 'user', content: 'hi' },
    ]),
  );
  const input = bodyOf(calls[0])['input'] as readonly Record<string, unknown>[];
  assert.deepEqual(input[0], { role: 'assistant', content: 'note' });
  assert.deepEqual(input[1], {
    type: 'function_call',
    call_id: 'call_9',
    name: 'x',
    arguments: '{"a":1}',
  });
  assert.deepEqual(input[2], { role: 'assistant', content: 'plain' });
  assert.deepEqual(input[3], { role: 'user', content: 'hi' });
});

test('ResponsesModel.generate：状态映射/空 usage/形状与 HTTP 错误', async () => {
  const model = new ResponsesModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'responses-test',
  });
  stubFetch(() =>
    jsonResponse({ id: 'r1', status: 'completed', output: [{ type: 'message', content: [] }], usage: null }),
  );
  const completed = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(completed.finishReason, 'stop');
  assert.equal(completed.usage, undefined);
  assert.equal(completed.text, undefined);
  assert.equal(bodyOf(calls[0])['store'], false);
  assert.equal(bodyOf(calls[0])['instructions'], undefined);
  assert.equal(bodyOf(calls[0])['max_output_tokens'], undefined);
  assert.equal(bodyOf(calls[0])['reasoning'], undefined);
  assert.equal(bodyOf(calls[0])['text'], undefined);

  stubFetch(() => jsonResponse({ id: 'r2', status: 'queued', output: [{ type: 'message', content: [] }] }));
  const queued = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(queued.finishReason, 'queued');

  stubFetch(() => jsonResponse({ id: 'r3', output: [{ type: 'message', content: [] }] }));
  const noStatus = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(noStatus.finishReason, undefined);

  for (const malformed of [{}, { output: [] }, { output: [null] }]) {
    stubFetch(() => jsonResponse(malformed));
    await assert.rejects(
      () => model.generate(requestOf([userMessage('hi')])),
      (error: unknown) => error instanceof ModelCallError && error.status === 200,
    );
  }

  stubFetch(() => jsonResponse({ error: { message: 'maximum context length is 8192 tokens' } }, 400));
  await assert.rejects(
    () => model.generate(requestOf([userMessage('hi')])),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.status === 400 &&
      /maximum context length/u.test(error.responseBody ?? ''),
  );
});

test('ResponsesModel.stream：累积文本/工具参数与 response.completed 终态', async () => {
  stubFetch(() =>
    sseResponse([
      'data: {"type":"response.output_text.delta","delta":"hel"}',
      'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"item_1","call_id":"call_1","name":"read","arguments":"{\\"a\\":"}}',
      'data: {"type":"response.function_call_arguments.delta","item_id":"item_1","delta":"1}"}',
      'event: response.output_text.delta\ndata: {"delta":"lo"}',
      'data: {"type":"response.completed","response":{"id":"resp_stream","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"done"}]},{"type":"function_call","call_id":"call_1","name":"read","arguments":"{\\"a\\":1}"}],"usage":{"input_tokens":5,"output_tokens":1,"total_tokens":6,"input_tokens_details":{"cached_tokens":2}}}}',
      'data: [DONE]',
    ]),
  );
  const model = new ResponsesModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'responses-test',
    requestTimeoutMs: 0,
  });
  const deltas: string[] = [];
  const toolDeltas: unknown[] = [];
  const output = await model.stream(requestOf([userMessage('hi')]), {
    onText: (text) => deltas.push(text),
    onToolInput: (delta) => toolDeltas.push(delta),
  });

  assert.deepEqual(deltas, ['hel', 'lo']);
  assert.equal(output.text, 'done');
  assert.equal(output.finishReason, 'stop');
  assert.equal(output.usage?.totalTokens, 6);
  assert.equal(output.usage?.cachedPromptTokens, 2);
  assert.equal(output.toolCalls?.[0]?.id, 'call_1');
  assert.equal(toolDeltas.length, 2);
  assert.equal(model.responseId(), 'resp_stream');
});

test('ResponsesModel.stream：错误事件/response.failed/畸形帧/断流/空体降级/非 2xx', async () => {
  const model = new ResponsesModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'responses-test',
    requestTimeoutMs: 0,
  });
  stubFetch(() => sseResponse(['data: {"type":"error","error":{"code":"server_error","message":"boom"}}']));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.status === 500,
  );

  stubFetch(() =>
    sseResponse([
      'data: {"type":"response.failed","response":{"error":{"type":"overloaded_error","message":"busy"}}}',
    ]),
  );
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.status === 529,
  );

  stubFetch(() => sseResponse(['data: not-json']));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );

  stubFetch(() => sseResponse(['data: {"type":"response.output_text.delta","delta":"partial"}']));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) =>
      error instanceof ModelCallError && error.retryable === false && /不完整/u.test(error.message),
  );

  let responseFallbackStep = 0;
  stubFetch(() =>
    responseFallbackStep++ === 0
      ? new Response(null, { status: 200 })
      : jsonResponse({ id: 'r4', status: 'completed', output: [{ type: 'message', content: [] }] }),
  );
  const fallback = await model.stream(requestOf([userMessage('hi')]), {
    onText: () => undefined,
  });
  assert.equal(fallback.finishReason, 'stop');

  stubFetch(() => jsonResponse({ error: { message: 'down' } }, 503));
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.status === 503,
  );

  stubFetch(() =>
    sseResponse([
      'data: {"type":"response.incomplete","response":{"id":"r5","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"message","content":[]}]}}',
    ]),
  );
  const incomplete = await model.stream(requestOf([userMessage('hi')]), {
    onText: () => undefined,
  });
  assert.equal(incomplete.finishReason, 'length');
});
