/**
 * 域 A / model 适配器补测（一）：Gemini 原生适配器与线体映射。
 *
 * 网络层用 `vi.stubGlobal('fetch', ...)` 替代：断言 URL / 请求体 / 鉴权头，
 * 并把 2xx 畸形体、错误信封、流式断流等 fail-closed 路径逐条跑通。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type {
  ModelMessage,
  ModelRequest,
  ModelToolSpec,
  StreamCallbacks,
} from '../../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../../src/contracts/ports/model/model.ts';
import { GeminiModel } from '../../../src/kernel/adapters/model/geminiModel.ts';
import { GeminiWire } from '../../../src/kernel/adapters/model/geminiWire.ts';
import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';
import { ToolCallIdAllocator } from '../../../src/kernel/adapters/model/toolCallIdAllocator.ts';

const BASE_URL = 'https://gemini.example/v1beta';

const modelOf = (overrides: Partial<ConstructorParameters<typeof GeminiModel>[0]> = {}): GeminiModel =>
  new GeminiModel({
    apiKey: 'test-key',
    model: 'gemini-test',
    baseUrl: BASE_URL,
    timeoutMs: 0,
    ...overrides,
  });

const requestOf = (messages: readonly ModelMessage[], overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  messages,
  tools: [],
  ...overrides,
});

interface FetchCapture {
  readonly calls: { readonly url: string; readonly init: RequestInit | undefined }[];
}

const stubFetch = (
  responder: (url: string, init: RequestInit | undefined) => Promise<Response>,
): FetchCapture => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const mock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return responder(url, init);
  });
  vi.stubGlobal('fetch', mock);
  return { calls };
};

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const sseResponse = (frames: readonly string[]): Response => {
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const frame of frames) {
        controller.enqueue(new TextEncoder().encode(`data: ${frame}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};

const callbacksOf = (): {
  readonly callbacks: StreamCallbacks;
  readonly texts: string[];
  readonly toolInputs: { id: string; name: string; partialJson: string }[];
} => {
  const texts: string[] = [];
  const toolInputs: { id: string; name: string; partialJson: string }[] = [];
  return {
    texts,
    toolInputs,
    callbacks: {
      onText: (text) => texts.push(text),
      onToolInput: (delta) => toolInputs.push({ ...delta } as never),
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('GeminiModel：缺 Key fail-closed；配置 / 环境变量 / 默认值解析', async () => {
  await KernelEnv.withSnapshot({}, () => {
    assert.throws(() => new GeminiModel({ model: 'm' }), /API Key/u);
    assert.throws(() => new GeminiModel({ apiKey: '   ', model: 'm' }), /API Key/u);
  });

  await KernelEnv.withSnapshot(
    {
      GEMINI_API_KEY: ' env-key ',
      GEMINI_BASE_URL: 'https://env.example/',
      GEMINI_MODEL: 'env-model',
    },
    async () => {
      const capture = stubFetch(async () => jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
      const model = new GeminiModel({ model: '   ' });
      assert.equal(model.name, 'gemini');
      await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
      assert.equal(capture.calls[0]?.url, 'https://env.example/v1beta/models/env-model:generateContent');
      const headers = capture.calls[0]?.init?.headers as Record<string, string>;
      assert.equal(headers['x-goog-api-key'], 'env-key');
    },
  );

  await KernelEnv.withSnapshot(
    { GOOGLE_API_KEY: 'google-env', GEMINI_BASE_URL: 'https://env2.example/v1beta/' },
    async () => {
      const capture = stubFetch(async () => jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
      const model = new GeminiModel({ model: 'models/already-qualified' });
      await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
      assert.equal(
        capture.calls[0]?.url,
        'https://env2.example/v1beta/models/already-qualified:generateContent',
      );
    },
  );

  await KernelEnv.withSnapshot({ GEMINI_API_KEY: 'k' }, async () => {
    const capture = stubFetch(async () => jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    const model = new GeminiModel({ model: 'fallback-model', requestTimeoutMs: 0 });
    await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
    assert.match(capture.calls[0]?.url ?? '', /generativelanguage\.googleapis\.com\/v1beta/u);
  });
});

test('GeminiModel：请求体组装（system / 工具轮次 / 附件 / generationConfig）', async () => {
  const capture = stubFetch(async () =>
    jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
  );
  const tools: readonly ModelToolSpec[] = [
    {
      name: 'get_weather',
      description: 'weather',
      parameters: { type: 'object', properties: { city: { type: 'string' } } },
    },
    { name: 'bad_schema', description: 'bad', parameters: 'not-an-object' },
  ];
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: 'sys-a' },
    { role: 'system', content: 'sys-b' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 'call-1', name: 'get_weather', arguments: { city: 'x' } },
        {
          id: 'call-2',
          name: 'get_time',
          arguments: {},
          thinkingSignature: 'sig-a',
          thoughtSignature: 'sig-b',
        },
      ],
    },
    { role: 'tool', toolCallId: 'call-1', content: 'sunny' },
    { role: 'tool', toolCallId: 'call-2', content: 'noon' },
    { role: 'tool', content: 'orphan' },
    {
      role: 'user',
      content: 'see attachments',
      images: [
        { url: 'data:image/png;base64,AAAA', mediaType: 'image/png' },
        { data: 'BBBB', mediaType: 'image/jpeg' },
        { url: 'https://example.com/pic.png' },
      ],
      files: [
        { name: 'doc.pdf', mediaType: 'application/pdf', data: 'data:application/pdf;base64,CCCC' },
        { name: 'shot.png', mediaType: 'image/png', url: 'https://example.com/x.png' },
        { name: 'notes.txt', mediaType: 'text/plain' },
      ],
    },
  ];
  const model = modelOf({ maxOutputTokens: 128, reasoningEffort: 'low' });
  await model.generate(
    requestOf(messages, {
      tools,
      temperature: 0.25,
      maxOutputTokens: 64,
      reasoningEffort: 'medium',
      responseFormat: {
        kind: 'json-schema',
        name: 'out',
        schema: { type: 'object' },
        strict: true,
      },
    }),
  );
  const init = capture.calls[0]?.init;
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  assert.deepEqual(body['systemInstruction'], { parts: [{ text: 'sys-a\nsys-b' }] });
  const contents = body['contents'] as {
    role: string;
    parts: Record<string, unknown>[];
  }[];
  assert.equal(contents[0]?.role, 'model');
  const firstParts = contents[0]?.parts ?? [];
  assert.equal(firstParts[0]?.['functionCall'] !== undefined, true);
  assert.equal((firstParts[1]?.['functionCall'] as Record<string, unknown>)['thoughtSignature'], 'sig-a');
  const userParts = contents.flatMap((content) => content.parts);
  assert.ok(userParts.some((part) => part['functionResponse'] !== undefined));
  // 孤儿 tool 结果在 sanitizeToolRounds 阶段即被丢弃：partsOf 的「[工具结果]」兜底分支不可达。
  assert.ok(userParts.some((part) => part['text'] === '[图片不可用] 仅支持内联 base64；请重新附加或上传到 Gemini Files API。'));
  assert.ok(userParts.some((part) => part['text'] === '[附件不可用] shot.png（image/png）：仅支持内联 base64。'));
  assert.ok(userParts.some((part) => part['text'] === '[附件] notes.txt（text/plain）'));
  assert.equal(JSON.stringify(body).includes('BBBB'), true);
  assert.equal(JSON.stringify(body).includes('CCCC'), true);
  const declarations = (body['tools'] as { functionDeclarations: Record<string, unknown>[] }[])[0]
    ?.functionDeclarations;
  assert.deepEqual(declarations?.[1]?.['parameters'], { type: 'object', properties: {} });
  const generation = body['generationConfig'] as Record<string, unknown>;
  assert.equal(generation['maxOutputTokens'], 64);
  assert.equal(generation['temperature'], 0.25);
  assert.deepEqual(generation['thinkingConfig'], { thinkingBudget: 8192 });
  assert.equal(generation['responseMimeType'], 'application/json');
  assert.deepEqual(generation['responseJsonSchema'], { type: 'object' });
});

test('GeminiModel：空 contents / 未知推理档位 fail-closed（不发请求）', async () => {
  const capture = stubFetch(async () => jsonResponse({}));
  const model = modelOf();
  await assert.rejects(
    model.generate(requestOf([{ role: 'system', content: 'only-system' }])),
    /contents 为空/u,
  );
  await assert.rejects(
    model.generate(
      requestOf([{ role: 'user', content: 'hi' }], { reasoningEffort: 'ultra-unknown' }),
    ),
    /无法把 reasoningEffort/u,
  );
  assert.equal(capture.calls.length, 0);
});

test('GeminiModel：非流式 2xx 解析（文本 / 思考 / 工具调用 / 用量 / 结束原因）', async () => {
  stubFetch(async () =>
    jsonResponse({
      candidates: [
        {
          content: {
            parts: [
              { text: 'hello' },
              { text: 'reasoning', thought: true },
              { functionCall: { name: 'do_thing', args: { a: 1 }, thoughtSignature: 'sig' } },
              { functionCall: { name: '  ', args: {} } },
              { text: '' },
            ],
          },
          finishReason: 'MAX_TOKENS',
        },
      ],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 5,
        thoughtsTokenCount: 2,
        totalTokenCount: 17,
        cachedContentTokenCount: 3,
      },
    }),
  );
  const output = await modelOf().generate(requestOf([{ role: 'user', content: 'hi' }]));
  assert.equal(output.text, 'hello');
  assert.equal(output.reasoning, 'reasoning');
  assert.deepEqual(output.thinking, { text: 'reasoning' });
  assert.equal(output.toolCalls?.length, 1);
  assert.equal(output.toolCalls?.[0]?.name, 'do_thing');
  assert.equal(output.toolCalls?.[0]?.id.startsWith('gemini-tool-'), true);
  assert.equal(output.toolCalls?.[0]?.thinkingSignature, 'sig');
  assert.deepEqual(output.usage, {
    promptTokens: 10,
    completionTokens: 7,
    totalTokens: 17,
    cachedPromptTokens: 3,
  });
  assert.equal(output.finishReason, 'length');
});

test('GeminiModel：2xx 畸形体 / 错误信封 / 安全拦截 / 缺候选 / 空体均结构化失败', async () => {
  const model = modelOf();
  const cases: { readonly response: Response; readonly pattern: RegExp }[] = [
    { response: new Response('not-json', { status: 200 }), pattern: /不是合法 JSON/u },
    {
      response: jsonResponse({ error: { type: 'overloaded_error', message: 'busy' } }),
      pattern: /错误信封/u,
    },
    { response: jsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }), pattern: /安全策略拦截/u },
    { response: jsonResponse({ candidates: [] }), pattern: /缺少候选回答/u },
    { response: jsonResponse({}), pattern: /缺少候选回答/u },
    { response: new Response(null, { status: 200 }), pattern: /不是合法 JSON/u },
  ];
  for (const item of cases) {
    stubFetch(async () => item.response);
    await assert.rejects(
      model.generate(requestOf([{ role: 'user', content: 'hi' }])),
      item.pattern,
    );
  }

  stubFetch(async () => jsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }));
  try {
    await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
    assert.fail('应当抛错');
  } catch (error) {
    assert.ok(error instanceof ModelCallError);
    assert.equal(error.status, 200);
    assert.equal(error.retryable, false);
    assert.equal(error.retryable, false);
    assert.match(error.responseBody ?? '', /SAFETY/u);
  }

  stubFetch(async () =>
    jsonResponse({ candidates: [{ content: { parts: [{ text: 'filtered' }] }, finishReason: 'SAFETY' }] }),
  );
  const filtered = await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
  assert.equal(filtered.finishReason, 'content_filter');
});

test('GeminiModel：非 2xx 携带 status / retryable / retryAfterMs / responseBody', async () => {
  stubFetch(async () =>
    jsonResponse({ error: 'busy' }, 429, { 'retry-after': '2' }),
  );
  const model = modelOf();
  try {
    await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
    assert.fail('应当抛错');
  } catch (error) {
    assert.ok(error instanceof ModelCallError);
    assert.equal(error.status, 429);
    assert.equal(error.retryable, true);
    assert.equal(error.retryAfterMs, 2_000);
    assert.match(error.responseBody ?? '', /busy/u);
  }

  stubFetch(async () => jsonResponse({ error: 'bad' }, 400));
  await assert.rejects(model.generate(requestOf([{ role: 'user', content: 'hi' }])), /HTTP 400/u);
});

test('GeminiModel：空闲超时归类为可重试；调用方取消原样上抛', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted-by-guard'));
          });
        }),
    ),
  );
  const timedOut = modelOf({ timeoutMs: 5 });
  try {
    await timedOut.generate(requestOf([{ role: 'user', content: 'hi' }]));
    assert.fail('应当超时');
  } catch (error) {
    assert.ok(error instanceof ModelCallError);
    assert.equal(error.retryable, true);
    assert.match(error.message, /超时/u);
  }

  const controller = new AbortController();
  controller.abort();
  const capture = stubFetch(async (_url, init) => {
    assert.equal(init?.signal?.aborted, true);
    return jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
  });
  const output = await modelOf().generate(
    requestOf([{ role: 'user', content: 'hi' }], { signal: controller.signal }),
  );
  assert.equal(output.text, 'ok');
  assert.equal(capture.calls.length, 1);
});

test('GeminiModel：流式 SSE（文本 / 思考 / 工具参数合并 / 用量 / 终止）', async () => {
  stubFetch(async (_url, init) => {
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers['accept'], 'text/event-stream');
    return sseResponse([
      JSON.stringify({ candidates: [{ content: { parts: [{ text: 'he' }] } }] }),
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'llo' }, { text: 'think', thought: true }] } }],
      }),
      JSON.stringify({
        candidates: [
          { content: { parts: [{ functionCall: { id: 'call-x', name: 'do', args: { a: 1 } } }] } },
        ],
      }),
      JSON.stringify({
        candidates: [
          { content: { parts: [{ functionCall: { id: 'call-x', name: 'do', args: { b: 2 } } }] } },
        ],
      }),
      JSON.stringify({
        usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3, totalTokenCount: 5 },
      }),
      JSON.stringify({ candidates: [{ finishReason: 'STOP' }] }),
      '[DONE]',
    ]);
  });
  const { callbacks, texts, toolInputs } = callbacksOf();
  const output = await modelOf().stream(
    requestOf([{ role: 'user', content: 'hi' }]),
    callbacks,
  );
  assert.deepEqual(texts, ['he', 'llo']);
  assert.equal(output.text, 'hello');
  assert.equal(output.reasoning, 'think');
  assert.deepEqual(output.thinking, { text: 'think' });
  assert.equal(output.toolCalls?.length, 1);
  assert.deepEqual(output.toolCalls?.[0]?.arguments, { a: 1, b: 2 });
  assert.equal(toolInputs.length, 2);
  assert.deepEqual(output.usage, { promptTokens: 2, completionTokens: 3, totalTokens: 5 });
  assert.equal(output.finishReason, 'stop');
});

test('GeminiModel：流式缺体 / 非 2xx / 畸形帧 / 流中错误 / 断流', async () => {
  const model = modelOf();
  stubFetch(async () => new Response(null, { status: 200 }));
  await assert.rejects(
    model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    /缺少响应体/u,
  );

  stubFetch(async () => jsonResponse({ error: 'rate' }, 429));
  await assert.rejects(
    model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    /HTTP 429/u,
  );

  stubFetch(async () => sseResponse(['{not-json']));
  await assert.rejects(
    model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    /流帧不是合法 JSON/u,
  );

  stubFetch(async () => sseResponse([JSON.stringify({ error: { code: 429, message: 'rate-limit' } })]));
  try {
    await model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks);
    assert.fail('应当抛错');
  } catch (error) {
    assert.ok(error instanceof ModelCallError);
    assert.equal(error.status, 429);
    assert.equal(error.retryable, true);
  }

  stubFetch(async () => sseResponse([JSON.stringify({ error: { status: 'overloaded', message: 'busy' } })]));
  try {
    await model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks);
    assert.fail('应当抛错');
  } catch (error) {
    assert.ok(error instanceof ModelCallError);
    assert.equal(error.status, 529);
  }

  stubFetch(async () =>
    sseResponse([
      JSON.stringify({ candidates: [{ content: { parts: [{ text: 'partial' }] } }] }),
      JSON.stringify({ usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 } }),
    ]),
  );
  try {
    await model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks);
    assert.fail('应当抛错');
  } catch (error) {
    assert.ok(error instanceof ModelCallError);
    assert.match(error.message, /流式响应不完整/u);
    assert.deepEqual(error.usage, { promptTokens: 1, completionTokens: 2, totalTokens: 3 });
  }
});

test('GeminiWire：推理预算 / 结构化输出 / 工具声明与调用', () => {
  assert.equal(GeminiWire.thinkingConfigOf(undefined), undefined);
  assert.equal(GeminiWire.thinkingConfigOf(''), undefined);
  assert.deepEqual(GeminiWire.thinkingConfigOf('low'), { thinkingBudget: 2_048 });
  assert.deepEqual(GeminiWire.thinkingConfigOf('max', 10_000), { thinkingBudget: 10_000 });
  assert.deepEqual(GeminiWire.thinkingConfigOf('none'), { thinkingBudget: 0 });
  assert.throws(() => GeminiWire.thinkingConfigOf('turbo'), /无法把 reasoningEffort/u);
  assert.equal(GeminiWire.thinkingBudgetCapFor('gemini-2.5-pro'), 32_768);
  assert.equal(GeminiWire.thinkingBudgetCapFor('models/gemini-2.5-pro-preview'), 32_768);
  assert.equal(GeminiWire.thinkingBudgetCapFor('gemini-2.5-flash'), 24_576);

  assert.equal(GeminiWire.responseFormatOf(undefined), undefined);
  assert.equal(GeminiWire.responseFormatOf({ kind: 'text' }), undefined);
  assert.deepEqual(GeminiWire.responseFormatOf({ kind: 'json-object' }), {
    responseMimeType: 'application/json',
  });
  assert.deepEqual(
    GeminiWire.responseFormatOf({ kind: 'json-schema', name: 'x', schema: { type: 'object' } }),
    { responseMimeType: 'application/json', responseJsonSchema: { type: 'object' } },
  );

  const declarations = GeminiWire.functionDeclarations([
    { name: 'a', description: 'A', parameters: { type: 'object' } },
    { name: 'b', description: 'B', parameters: [] },
    { name: 'c', description: 'C', parameters: null },
  ]);
  assert.deepEqual(declarations[0], {
    name: 'a',
    description: 'A',
    parameters: { type: 'object' },
  });
  assert.deepEqual(declarations[1], {
    name: 'b',
    description: 'B',
    parameters: { type: 'object', properties: {} },
  });

  const allocator = new ToolCallIdAllocator();
  assert.equal(GeminiWire.toolCallOf({ name: '   ' }, allocator), undefined);
  const synthetic = GeminiWire.toolCallOf({ name: 'tool-a', args: { a: 1 } }, allocator);
  assert.equal(synthetic?.id.startsWith('gemini-tool-'), true);
  const explicit = GeminiWire.toolCallOf(
    { id: 'given', name: ' tool-b ', args: '{"b":2}' },
    allocator,
  );
  assert.equal(explicit?.id, 'given');
  assert.deepEqual(explicit?.arguments, { b: 2 });
  const repaired = GeminiWire.toolCallOf(
    { name: 'tool-c', args: '{"c":3,}' },
    allocator,
  );
  assert.equal(repaired?.repaired, true);
  const invalid = GeminiWire.toolCallOf({ name: 'tool-d', args: '{oops' }, allocator);
  assert.equal(invalid?.parseError !== undefined, true);
  const signatures = GeminiWire.toolCallOf(
    { name: 'tool-e', args: {}, thoughtSignature: 'sig' },
    allocator,
  );
  assert.equal(signatures?.thinkingSignature, 'sig');
});

test('GeminiWire：参数窄化 / 用量 / 结束原因 / inlineData / 流错误', () => {
  assert.deepEqual(GeminiWire.argumentsOf(undefined), {});
  assert.deepEqual(GeminiWire.argumentsOf(null), {});
  assert.deepEqual(GeminiWire.argumentsOf('{"x":1}'), { x: 1 });
  assert.deepEqual(GeminiWire.argumentsOf({ y: 2 }), { y: 2 });
  const array = GeminiWire.argumentsOfDetailed([1, 2]);
  assert.equal(array.error !== undefined, true);
  assert.deepEqual(array.arguments, {});
  assert.equal(GeminiWire.argumentsOfDetailed(42).error !== undefined, true);

  assert.equal(GeminiWire.usageOf(undefined), undefined);
  assert.equal(GeminiWire.usageOf({}), undefined);
  assert.deepEqual(GeminiWire.usageOf({ promptTokenCount: 4, totalTokenCount: 9 }), {
    promptTokens: 4,
    completionTokens: 5,
    totalTokens: 9,
  });
  assert.deepEqual(GeminiWire.usageOf({ candidatesTokenCount: -1, thoughtsTokenCount: 3 }), {
    promptTokens: 0,
    completionTokens: 3,
    totalTokens: 3,
  });

  assert.equal(GeminiWire.finishReasonOf(undefined), undefined);
  assert.equal(GeminiWire.finishReasonOf(''), undefined);
  assert.equal(GeminiWire.finishReasonOf('SAFETY'), 'content_filter');
  assert.equal(GeminiWire.finishReasonOf('MAX_TOKENS'), 'length');
  assert.equal(GeminiWire.finishReasonOf('SOMETHING_ELSE'), 'SOMETHING_ELSE');

  assert.equal(GeminiWire.inlineDataOf(undefined, undefined, undefined), undefined);
  assert.equal(GeminiWire.inlineDataOf('https://x/y.png', undefined, undefined), undefined);
  assert.deepEqual(GeminiWire.inlineDataOf(undefined, 'AAAA', 'image/png'), {
    mimeType: 'image/png',
    data: 'AAAA',
  });
  assert.deepEqual(GeminiWire.inlineDataOf('data:image/png;base64,BBBB', undefined, undefined), {
    mimeType: 'image/png',
    data: 'BBBB',
  });
  assert.equal(GeminiWire.inlineDataOf('data:image/png,BBBB', undefined, undefined), undefined);
  assert.equal(GeminiWire.inlineDataOf('dataimage/png;base64,BBBB', undefined, undefined), undefined);
  assert.equal(GeminiWire.inlineDataOf('data:image/png;base64,', undefined, undefined), undefined);
  assert.deepEqual(GeminiWire.inlineDataOf('data:;base64,CCCC', undefined, 'image/x'), {
    mimeType: 'image/x',
    data: 'CCCC',
  });

  const numeric = GeminiWire.streamErrorOf({ code: 503, message: 'down' });
  assert.equal(numeric.status, 503);
  assert.equal(numeric.retryable, true);
  const noMessage = GeminiWire.streamErrorOf({ code: 400 });
  assert.match(noMessage.message, /HTTP 400/u);
  const textual = GeminiWire.streamErrorOf({ status: 'overloaded', message: 'busy' });
  assert.equal(textual.status, 529);
  const unknown = GeminiWire.streamErrorOf({});
  assert.equal(unknown.status, 500);

  assert.equal(GeminiWire.positiveInt(undefined), undefined);
  assert.equal(GeminiWire.positiveInt(Number.NaN), undefined);
  assert.equal(GeminiWire.positiveInt(0), undefined);
  assert.equal(GeminiWire.positiveInt(2.9), 2);
});
