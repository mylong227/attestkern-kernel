/**
 * 覆盖率补测（wave3 / models）：Gemini 原生适配器与 GeminiWire 线体映射。
 *
 * 所有 fetch 走 `vi.stubGlobal` 注入桩；SSE 用 ReadableStream 桩构造。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type {
  ModelMessage,
  ModelRequest,
  ModelToolSpec,
  StreamCallbacks,
} from '../../../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../../../src/contracts/ports/model/model.ts';
import { GeminiModel } from '../../../../src/kernel/adapters/model/geminiModel.ts';
import { GeminiWire } from '../../../../src/kernel/adapters/model/geminiWire.ts';
import { ToolCallIdAllocator } from '../../../../src/kernel/adapters/model/toolCallIdAllocator.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

const BASE_URL = 'https://gemini.example/v1beta';

const modelOf = (overrides: Partial<ConstructorParameters<typeof GeminiModel>[0]> = {}): GeminiModel =>
  new GeminiModel({
    apiKey: 'test-key',
    model: 'gemini-test',
    baseUrl: BASE_URL,
    timeoutMs: 0,
    ...overrides,
  });

const requestOf = (
  messages: readonly ModelMessage[],
  overrides: Partial<ModelRequest> = {},
): ModelRequest => ({ messages, tools: [], ...overrides });

interface FetchCapture {
  readonly calls: { readonly url: string; readonly init: RequestInit | undefined }[];
}

const stubFetch = (
  responder: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): FetchCapture => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      calls.push({ url, init });
      return responder(url, init);
    },
  );
  return { calls };
};

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const sseResponse = (frames: readonly string[]): Response => {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(
          encoder.encode(frames.map((frame) => `data: ${frame}\n\n`).join('')),
        );
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
};

const callbacksOf = (): {
  readonly callbacks: StreamCallbacks;
  readonly texts: string[];
  readonly toolInputs: unknown[];
} => {
  const texts: string[] = [];
  const toolInputs: unknown[] = [];
  return {
    texts,
    toolInputs,
    callbacks: {
      onText: (text) => texts.push(text),
      onToolInput: (delta) => toolInputs.push(delta),
    },
  };
};

const bodyOf = (capture: FetchCapture): Record<string, unknown> => {
  const init = capture.calls[0]?.init;
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('GeminiModel：Key/基址/模型解析（环境变量优先级、版本段、资源前缀、默认值）', async () => {
  KernelEnv.withSnapshot({}, () => {
    assert.throws(() => new GeminiModel({ model: 'm' }), /API Key/u);
    assert.throws(() => new GeminiModel({ apiKey: '   ', model: 'm' }), /API Key/u);
  });

  KernelEnv.withSnapshot(
    {
      GEMINI_API_KEY: ' env-key ',
      GEMINI_BASE_URL: 'https://env.example/',
      GEMINI_MODEL: 'env-model',
    },
    async () => {
      const capture = stubFetch(() =>
        jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
      );
      const model = new GeminiModel({ model: '   ' });
      assert.equal(model.name, 'gemini');
      await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
      assert.equal(capture.calls[0]?.url, 'https://env.example/v1beta/models/env-model:generateContent');
      assert.equal(
        (capture.calls[0]?.init?.headers as Record<string, string>)['x-goog-api-key'],
        'env-key',
      );
    },
  );

  KernelEnv.withSnapshot(
    { GOOGLE_API_KEY: 'google-env', GEMINI_BASE_URL: 'https://env2.example/v1beta/' },
    async () => {
      const capture = stubFetch(() =>
        jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
      );
      const model = new GeminiModel({ model: 'models/already-qualified' });
      await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
      assert.equal(
        capture.calls[0]?.url,
        'https://env2.example/v1beta/models/already-qualified:generateContent',
      );
    },
  );

  KernelEnv.withSnapshot({ GEMINI_API_KEY: 'k' }, async () => {
    const capture = stubFetch(() =>
      jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
    );
    const model = new GeminiModel({ model: '', requestTimeoutMs: 0 });
    await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
    assert.match(capture.calls[0]?.url ?? '', /models\/gemini-2\.5-flash:generateContent/u);
  });

  KernelEnv.withSnapshot({ GEMINI_API_KEY: 'k' }, async () => {
    const capture = stubFetch(() =>
      jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
    );
    const model = new GeminiModel({ model: 'fallback-model', requestTimeoutMs: 0 });
    await model.generate(requestOf([{ role: 'user', content: 'hi' }]));
    assert.match(capture.calls[0]?.url ?? '', /generativelanguage\.googleapis\.com\/v1beta/u);
  });
});

test('GeminiModel：请求体（system/工具轮次/附件/generationConfig）', async () => {
  const capture = stubFetch(() =>
    jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
  );
  const tools: readonly ModelToolSpec[] = [
    {
      name: 'get_weather',
      description: 'weather',
      parameters: { type: 'object', properties: { city: { type: 'string' } } },
    },
    { name: 'bad_schema', description: 'bad', parameters: 'not-an-object' as never },
  ];
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: 'sys-a' },
    { role: 'system', content: 'sys-b' },
    { role: 'user', content: '' },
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
        {
          id: 'call-3',
          name: 'legacy',
          arguments: {},
          thoughtSignature: 'sig-b',
        },
        { id: 'call-4', name: 'none', arguments: {} },
      ],
    },
    { role: 'tool', toolCallId: 'call-1', content: 'sunny' },
    { role: 'tool', toolCallId: 'call-2', content: 'noon' },
    { role: 'tool', toolCallId: 'call-3', content: 'legacy' },
    { role: 'tool', toolCallId: 'call-4', content: 'none' },
    { role: 'assistant', content: 'plain text' },
    { role: 'tool', content: 'orphan' },
    {
      role: 'user',
      content: 'see attachments',
      images: [
        { url: 'data:image/png;base64,AAAA', mediaType: 'image/png' },
        { data: 'BBBB', mediaType: 'image/jpeg' },
        { url: 'https://example.com/pic.png' },
        {} as never,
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
      responseFormat: { kind: 'json-schema', name: 'out', schema: { type: 'object' }, strict: true },
    }),
  );
  const body = bodyOf(capture);
  assert.deepEqual(body['systemInstruction'], { parts: [{ text: 'sys-a\nsys-b' }] });
  const contents = body['contents'] as { role: string; parts: Record<string, unknown>[] }[];
  assert.equal(contents[0]?.role, 'model');
  const firstParts = contents[0]?.parts ?? [];
  assert.equal(firstParts[0]?.['functionCall'] !== undefined, true);
  assert.equal(
    (firstParts[1]?.['functionCall'] as Record<string, unknown>)['thoughtSignature'],
    'sig-a',
  );
  assert.equal(
    (firstParts[2]?.['functionCall'] as Record<string, unknown>)['thoughtSignature'],
    'sig-b',
  );
  assert.deepEqual(firstParts[3]?.['functionCall'], { id: 'call-4', name: 'none', args: {} });
  const parts = contents.flatMap((content) => content.parts);
  assert.ok(parts.some((part) => part['functionResponse'] !== undefined));
  assert.ok(
    parts.some(
      (part) =>
        part['text'] ===
        '[图片不可用] 仅支持内联 base64；请重新附加或上传到 Gemini Files API。',
    ),
  );
  assert.ok(parts.some((part) => part['text'] === '[附件不可用] shot.png（image/png）：仅支持内联 base64。'));
  assert.ok(parts.some((part) => part['text'] === '[附件] notes.txt（text/plain）'));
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

  const emptyCapture = stubFetch(() => jsonResponse({}));
  await assert.rejects(
    model.generate(requestOf([{ role: 'system', content: 'only-system' }])),
    /contents 为空/u,
  );
  await assert.rejects(
    model.generate(requestOf([{ role: 'user', content: 'hi' }], { reasoningEffort: 'ultra' })),
    /无法把 reasoningEffort/u,
  );
  assert.equal(emptyCapture.calls.length, 0);
});

test('GeminiModel.generate：解析/用量/结束原因/安全拦截/形状与 HTTP 错误', async () => {
  stubFetch(() =>
    jsonResponse({
      candidates: [
        {
          content: {
            parts: [
              { text: 'hello' },
              { text: 'reasoning', thought: true },
              { functionCall: { name: 'do_thing', args: { a: 1 }, thoughtSignature: 'sig' } },
              { functionCall: { name: '  ', args: {} } },
              { functionCall: { name: 'noid', args: '{"b":2}' } },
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
  assert.equal(output.toolCalls?.length, 2);
  assert.equal(output.toolCalls?.[0]?.name, 'do_thing');
  assert.equal(output.toolCalls?.[0]?.id.startsWith('gemini-tool-'), true);
  assert.equal(output.toolCalls?.[0]?.thinkingSignature, 'sig');
  assert.deepEqual(output.toolCalls?.[1]?.arguments, { b: 2 });
  assert.deepEqual(output.usage, {
    promptTokens: 10,
    completionTokens: 7,
    totalTokens: 17,
    cachedPromptTokens: 3,
  });
  assert.equal(output.finishReason, 'length');

  stubFetch(() =>
    jsonResponse({
      candidates: [{ content: { parts: [{ text: 'keep' }] } }],
      promptFeedback: { blockReason: '   ' },
      usageMetadata: { totalTokenCount: 9 },
    }),
  );
  const filtered = await modelOf().generate(requestOf([{ role: 'user', content: 'hi' }]));
  // 空白 blockReason 视为未拦截（与 responseOf 的 trim 口径一致），不得静默标成 content_filter。
  assert.equal(filtered.finishReason, undefined);
  // R3-U8：只有 totalTokenCount、缺 prompt/candidates 两侧 ⇒ 用量按「未上报」处理（不伪造 0）。
  assert.equal(filtered.usage, undefined);

  const cases: { readonly response: Response; readonly pattern: RegExp }[] = [
    { response: new Response('not-json', { status: 200 }), pattern: /不是合法 JSON/u },
    {
      response: jsonResponse({ error: { type: 'overloaded_error', message: 'busy' } }),
      pattern: /错误信封/u,
    },
    { response: jsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }), pattern: /安全策略拦截/u },
    { response: jsonResponse({ promptFeedback: { blockReason: '   ' } }), pattern: /缺少候选回答/u },
    { response: jsonResponse({ promptFeedback: 'not-an-object' }), pattern: /缺少候选回答/u },
    { response: jsonResponse({ promptFeedback: { blockReason: 42 }, candidates: null }), pattern: /缺少候选回答/u },
    { response: jsonResponse({ candidates: [] }), pattern: /缺少候选回答/u },
    { response: jsonResponse({ candidates: 'none' }), pattern: /缺少候选回答/u },
    { response: jsonResponse({}), pattern: /缺少候选回答/u },
    { response: new Response(null, { status: 200 }), pattern: /不是合法 JSON/u },
  ];
  for (const item of cases) {
    stubFetch(() => item.response);
    await assert.rejects(
      modelOf().generate(requestOf([{ role: 'user', content: 'hi' }])),
      item.pattern,
    );
  }

  stubFetch(() =>
    jsonResponse({ error: { message: 'busy' } }, 429, { 'retry-after': '2' }),
  );
  await assert.rejects(
    () => modelOf().generate(requestOf([{ role: 'user', content: 'hi' }])),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.status === 429 &&
      error.retryable &&
      error.retryAfterMs === 2000,
  );
});

test('GeminiModel.stream：文本/思考/工具合并/用量/结束原因/提示拦截', async () => {
  const capture = stubFetch(() =>
    sseResponse([
      JSON.stringify({ candidates: [{ content: { parts: [{ text: 'he' }] } }] }),
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'llo' }, { text: 'think', thought: true }] } }],
      }),
      JSON.stringify({
        candidates: [{ content: { parts: [{ functionCall: { id: 'call-x', name: 'do', args: { a: 1 } } }] } }],
      }),
      JSON.stringify({
        candidates: [{ content: { parts: [{ functionCall: { id: 'call-x', name: 'do', args: { b: 2 } } }] } }],
      }),
      JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: 'solo', args: {} } }] } }] }),
      JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: '  ' } }] } }] }),
      JSON.stringify({
        usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3, totalTokenCount: 5 },
      }),
      JSON.stringify({ candidates: [{ finishReason: 'STOP' }] }),
      '[DONE]',
    ]),
  );
  const { callbacks, texts, toolInputs } = callbacksOf();
  const output = await modelOf().stream(requestOf([{ role: 'user', content: 'hi' }]), callbacks);
  assert.equal(
    (capture.calls[0]?.init?.headers as Record<string, string>)['accept'],
    'text/event-stream',
  );
  assert.deepEqual(texts, ['he', 'llo']);
  assert.equal(output.text, 'hello');
  assert.equal(output.reasoning, 'think');
  assert.equal(output.toolCalls?.length, 2);
  assert.deepEqual(output.toolCalls?.[0]?.arguments, { a: 1, b: 2 });
  assert.equal(toolInputs.length, 3);
  assert.deepEqual(output.usage, { promptTokens: 2, completionTokens: 3, totalTokens: 5 });
  assert.equal(output.finishReason, 'stop');

  stubFetch(() =>
    sseResponse([
      JSON.stringify({ candidates: [{ content: { parts: [{ text: 'x' }] } }] }),
      JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }),
    ]),
  );
  await assert.rejects(
    () =>
      modelOf().stream(requestOf([{ role: 'user', content: 'hi' }]), {
        onText: () => undefined,
      }),
    (error: unknown) =>
      error instanceof ModelCallError &&
      error.status === 200 &&
      error.retryable === false &&
      /安全策略拦截/u.test(error.message),
    '流式安全拦截必须与非流式同口径抛结构化错误（不得伪装成空回答）',
  );

  stubFetch(() => sseResponse([JSON.stringify({ candidates: [{}] }), '[DONE]']));
  const empty = await modelOf().stream(requestOf([{ role: 'user', content: 'hi' }]), {
    onText: () => undefined,
  });
  assert.equal(empty.text, undefined);
  assert.equal(empty.reasoning, undefined);
  assert.equal(empty.toolCalls, undefined);
  assert.equal(empty.usage, undefined);
  assert.equal(empty.finishReason, undefined);
});

test('GeminiModel.stream：空体/非 2xx/畸形帧/流中错误/断流/读取失败', async () => {
  const model = modelOf();
  stubFetch(() => new Response(null, { status: 200 }));
  await assert.rejects(
    () => model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    /缺少响应体/u,
  );

  stubFetch(() => jsonResponse({ error: 'rate' }, 429));
  await assert.rejects(
    () => model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    /HTTP 429/u,
  );

  stubFetch(() => sseResponse(['{not-json']));
  await assert.rejects(
    () => model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    /流帧不是合法 JSON/u,
  );

  stubFetch(() => sseResponse([JSON.stringify({ error: { code: 429, message: 'rate-limit' } })]));
  await assert.rejects(
    () => model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    (error: unknown) => error instanceof ModelCallError && error.status === 429 && error.retryable,
  );

  stubFetch(() => sseResponse([JSON.stringify({ error: { status: 'overloaded', message: 'busy' } })]));
  await assert.rejects(
    () => model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    (error: unknown) => error instanceof ModelCallError && error.status === 529,
  );

  stubFetch(() => sseResponse([JSON.stringify({ candidates: [{ content: { parts: [{ text: 'partial' }] } }] })]));
  await assert.rejects(
    () => model.stream(requestOf([{ role: 'user', content: 'hi' }]), callbacksOf().callbacks),
    (error: unknown) =>
      error instanceof ModelCallError && error.retryable === false && /不完整/u.test(error.message),
  );

  const broken = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.error(new Error('gemini read failed'));
    },
  });
  stubFetch(() => new Response(broken, { status: 200 }));
  await assert.rejects(
    () =>
      modelOf({ timeoutMs: 0 }).stream(requestOf([{ role: 'user', content: 'hi' }]), {
        onText: () => undefined,
      }),
    (error: unknown) => error instanceof Error && error.message === 'gemini read failed',
  );
});

test('GeminiWire：推理预算/结构化/工具参数/用量/结束原因/inlineData 分支', () => {
  assert.equal(GeminiWire.thinkingConfigOf(undefined), undefined);
  assert.equal(GeminiWire.thinkingConfigOf(''), undefined);
  assert.deepEqual(GeminiWire.thinkingConfigOf('max'), { thinkingBudget: 32_768 });
  assert.deepEqual(GeminiWire.thinkingConfigOf('max', 1000), { thinkingBudget: 1000 });
  assert.throws(() => GeminiWire.thinkingConfigOf('unknown'), /无法把 reasoningEffort/u);
  assert.equal(GeminiWire.thinkingBudgetCapFor('models/gemini-2.5-pro'), 32_768);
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

  assert.deepEqual(GeminiWire.functionDeclarations([{ name: 't', description: 't', parameters: null as never }]), [
    { name: 't', description: 't', parameters: { type: 'object', properties: {} } },
  ]);

  const allocator = new ToolCallIdAllocator();
  assert.equal(GeminiWire.toolCallOf({ name: '   ' }, allocator), undefined);
  assert.equal(GeminiWire.toolCallOf({ name: 42 as never }, allocator), undefined);
  const synthetic = GeminiWire.toolCallOf({ name: ' t ', id: '  ', args: null }, allocator);
  assert.ok(synthetic !== undefined);
  // 2026-12-12 CR5：合成 id 带进程/实例随机域。
  assert.match(synthetic.id, /^gemini-tool-[0-9a-z]+-[0-9a-f]{8}-[0-9a-f]{6}-0$/u);
  assert.deepEqual({ ...synthetic, id: 'id' }, { id: 'id', name: 't', arguments: {} });
  const repaired = GeminiWire.toolCallOf({ name: 'r', args: "{'a':1}" }, allocator);
  assert.ok(repaired !== undefined);
  assert.match(repaired.id, /^gemini-tool-[0-9a-z]+-[0-9a-f]{8}-[0-9a-f]{6}-1$/u);
  assert.deepEqual({ ...repaired, id: 'id' }, { id: 'id', name: 'r', arguments: { a: 1 }, repaired: true });
  assert.deepEqual(GeminiWire.toolCallOf({ name: 'u', id: 'id-1', args: [1] }, allocator), {
    id: 'id-1',
    name: 'u',
    arguments: {},
    parseError: 'Gemini 工具参数不是对象（实际 array）',
  });
  assert.deepEqual(GeminiWire.argumentsOfDetailed('{"a":1}'), { arguments: { a: 1 } });
  assert.deepEqual(GeminiWire.argumentsOf('{"a":1}'), { a: 1 });
  assert.deepEqual(GeminiWire.argumentsOf(null), {});
  assert.deepEqual(GeminiWire.argumentsOfDetailed(null), { arguments: {} });
  assert.deepEqual(GeminiWire.argumentsOfDetailed([1]), {
    arguments: {},
    error: 'Gemini 工具参数不是对象（实际 array）',
  });
  assert.deepEqual(GeminiWire.argumentsOfDetailed(42), {
    arguments: {},
    error: 'Gemini 工具参数不是对象（实际 number）',
  });

  assert.equal(GeminiWire.usageOf(undefined), undefined);
  assert.equal(GeminiWire.usageOf({}), undefined);
  // R3-U8（P2）：缺侧按**未上报**处理，不伪造 0（与 OpenAI/Responses 的 usage 口径对齐）。
  assert.equal(GeminiWire.usageOf({ totalTokenCount: 9 }), undefined, '缺 prompt 侧 ⇒ 整条不可用');
  assert.equal(GeminiWire.usageOf({ promptTokenCount: 2 }), undefined, '缺输出侧且无 total 可反推 ⇒ 不可用');
  assert.equal(GeminiWire.usageOf({ candidatesTokenCount: 2, thoughtsTokenCount: 1 }), undefined);
  assert.equal(GeminiWire.usageOf({ candidatesTokenCount: 2 }), undefined);
  assert.equal(GeminiWire.usageOf({ thoughtsTokenCount: 2 }), undefined);
  // 两侧齐全（或可由 total 反推）才产出用量。
  assert.deepEqual(GeminiWire.usageOf({ promptTokenCount: 2, totalTokenCount: 5 }), {
    promptTokens: 2,
    completionTokens: 3,
    totalTokens: 5,
  });
  assert.deepEqual(GeminiWire.usageOf({ promptTokenCount: 2, candidatesTokenCount: 2, thoughtsTokenCount: 1 }), {
    promptTokens: 2,
    completionTokens: 3,
    totalTokens: 5,
  });

  assert.equal(GeminiWire.finishReasonOf(undefined), undefined);
  assert.equal(GeminiWire.finishReasonOf(''), undefined);
  assert.equal(GeminiWire.finishReasonOf('safety'), 'content_filter');
  assert.equal(GeminiWire.finishReasonOf('MAX_TOKENS'), 'length');
  assert.equal(GeminiWire.finishReasonOf('OTHER'), 'OTHER');

  assert.deepEqual(GeminiWire.inlineDataOf(undefined, 'AAAA', 'image/png'), {
    mimeType: 'image/png',
    data: 'AAAA',
  });
  assert.deepEqual(GeminiWire.inlineDataOf(undefined, 'AAAA', undefined), {
    mimeType: 'application/octet-stream',
    data: 'AAAA',
  });
  assert.equal(GeminiWire.inlineDataOf('data:no-comma', undefined, undefined), undefined);
  assert.equal(GeminiWire.inlineDataOf('data:text/plain,abc', undefined, undefined), undefined);
  assert.deepEqual(GeminiWire.inlineDataOf('data:image/png;base64,ZZZZ', undefined, undefined), {
    mimeType: 'image/png',
    data: 'ZZZZ',
  });
  assert.equal(GeminiWire.inlineDataOf('data:image/png;base64,', undefined, undefined), undefined);
  assert.deepEqual(GeminiWire.inlineDataOf('data:;base64,QQ==', undefined, undefined), {
    mimeType: 'application/octet-stream',
    data: 'QQ==',
  });
  assert.deepEqual(GeminiWire.inlineDataOf('data:;base64,QQ==', undefined, 'image/png'), {
    mimeType: 'image/png',
    data: 'QQ==',
  });
  assert.deepEqual(GeminiWire.inlineDataOf(undefined, 'data:base64;base64,QQ==', 'image/jpeg'), {
    mimeType: 'base64',
    data: 'QQ==',
  });

  assert.equal(GeminiWire.positiveInt(undefined), undefined);
  assert.equal(GeminiWire.positiveInt(Number.NaN), undefined);
  assert.equal(GeminiWire.positiveInt(0), undefined);
  assert.equal(GeminiWire.positiveInt(1.9), 1);

  assert.equal(GeminiWire.streamErrorOf({ code: 429, message: 'rate' }).status, 429);
  assert.equal(GeminiWire.streamErrorOf({ code: 429 }).status, 429);
  assert.equal(GeminiWire.streamErrorOf({ status: 'overloaded', message: 'busy' }).status, 529);
  assert.equal(GeminiWire.streamErrorOf({ message: 'unknown status' }).status, 500);
});
