/**
 * attestkern-500a / model 域收口补测：守卫已武装路径、附件 data URI 缺省、结束原因归一化、
 * 流式回退位点与路由用量记账。
 *
 * 所有出网请求都经 `vi.stubGlobal('fetch')` 注入；SSE 用 ReadableStream 桩构造。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type {
  ModelMessage,
  ModelOutput,
  ModelPort,
  ModelRequest,
  StreamCallbacks,
} from '../../../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../../../src/contracts/ports/model/model.ts';
import { AnthropicModel } from '../../../../src/kernel/adapters/model/anthropicModel.ts';
import { GeminiModel } from '../../../../src/kernel/adapters/model/geminiModel.ts';
import { LlamaCppModel } from '../../../../src/kernel/adapters/model/llamaCppModel.ts';
import { ModelRouter } from '../../../../src/kernel/adapters/model/modelRouter.ts';
import { ModelResponseShape } from '../../../../src/kernel/adapters/model/modelResponseShape.ts';
import { OpenAiCompatibleModel } from '../../../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ResponsesInput } from '../../../../src/kernel/adapters/model/responsesInput.ts';
import { ResponsesModel } from '../../../../src/kernel/adapters/model/responsesModel.ts';
import { RetryingModel } from '../../../../src/kernel/adapters/model/retryingModel.ts';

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

const sseResponse = (frames: readonly string[]): Response =>
  streamResponse([`${frames.join('\n\n')}\n\n`], 'text/event-stream');

const ndjsonResponse = (lines: readonly string[]): Response =>
  streamResponse([...lines.map((line) => `${line}\n`)], 'application/x-ndjson');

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

// 守卫已武装（requestTimeoutMs > 0）：覆盖 finally / 每个 SSE 事件块上的 touch 分支。

test('OpenAiCompatibleModel：守卫已武装的 generate/stream 与仅 data 的附件缺省 MIME', async () => {
  stubFetch(() =>
    jsonResponse({ choices: [{ message: { content: 'ok' }, finish_reason: 'vendor_xyz' }] }),
  );
  const model = new OpenAiCompatibleModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'openai-test',
    requestTimeoutMs: 60_000,
  });
  const output = await model.generate(
    requestOf([
      {
        role: 'user',
        content: 'look',
        images: [{ data: 'AAAA' }],
        files: [{ name: 'j.png', mediaType: 'image/png', data: 'BBBB' }],
      },
    ]),
  );
  assert.equal(output.text, 'ok');
  assert.equal(output.finishReason, 'vendor_xyz');
  const parts = bodyOf(calls[0])['messages'] as readonly { content: unknown }[];
  const content = parts.at(-1)?.content as readonly {
    type: string;
    image_url?: { url: string };
  }[];
  assert.equal(content[1]?.image_url?.url, 'data:application/octet-stream;base64,AAAA');
  assert.equal(content[2]?.image_url?.url, 'data:image/png;base64,BBBB');

  stubFetch(() =>
    sseResponse([
      'data: {"choices":[{"delta":{"content":"hi"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"vendor_xyz"}]}',
      'data: [DONE]',
    ]),
  );
  calls.length = 0;
  const streamed = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(streamed.text, 'hi');
  assert.equal(streamed.finishReason, 'vendor_xyz');
  assert.ok(calls[0]?.init?.signal !== undefined);
});

test('AnthropicModel：守卫已武装的 generate/stream 与缺 index 的工具块回退位点', async () => {
  stubFetch(() =>
    jsonResponse({
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'vendor_xyz',
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  );
  const model = new AnthropicModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'anthropic-test',
    requestTimeoutMs: 60_000,
  });
  const output = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(output.finishReason, 'vendor_xyz');

  stubFetch(() =>
    sseResponse([
      'data: {"type":"message_start","message":{"usage":{"input_tokens":1}}}',
      'data: {"type":"content_block_start","content_block":{"type":"tool_use","id":"toolu_1","name":"read"}}',
      'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{\\"a\\":1}"}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}',
      'data: {"type":"message_stop"}',
      'data: [DONE]',
    ]),
  );
  calls.length = 0;
  const deltas: unknown[] = [];
  const streamed = await model.stream(requestOf([userMessage('hi')]), {
    onText: () => undefined,
    onToolInput: (delta) => deltas.push(delta),
  });
  assert.equal(streamed.finishReason, 'stop');
  assert.equal(streamed.toolCalls?.[0]?.name, 'read');
  assert.equal(deltas.length, 2);
});

test('LlamaCppModel：守卫已武装的 generate/stream（NDJSON）', async () => {
  stubFetch(() => jsonResponse({ message: { content: 'ok' }, done_reason: 'vendor_xyz' }));
  const model = new LlamaCppModel({
    baseUrl: 'http://model.test',
    model: 'local',
    requestTimeoutMs: 60_000,
  });
  const output = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(output.finishReason, 'vendor_xyz');

  stubFetch(() =>
    ndjsonResponse([
      '{"message":{"content":"hi"},"done":false}',
      '{"message":{"content":""},"done":true,"done_reason":"stop"}',
    ]),
  );
  calls.length = 0;
  const streamed = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(streamed.text, 'hi');
  assert.equal(streamed.finishReason, 'stop');
});

test('ResponsesModel：守卫已武装的 generate/stream 与缺 call_id 的工具增量回退', async () => {
  stubFetch(() =>
    jsonResponse({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
    }),
  );
  const model = new ResponsesModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'responses-test',
    requestTimeoutMs: 60_000,
  });
  const output = await model.generate(requestOf([userMessage('hi')]));
  assert.equal(output.text, 'ok');

  stubFetch(() =>
    sseResponse([
      'data: {"type":"response.output_text.delta","delta":"hi"}',
      'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"item_9","name":"do","arguments":"{}"}}',
      'data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"hi"}]}]}}',
      'data: [DONE]',
    ]),
  );
  calls.length = 0;
  const deltas: unknown[] = [];
  const streamed = await model.stream(requestOf([userMessage('hi')]), {
    onText: () => undefined,
    onToolInput: (delta) => deltas.push(delta),
  });
  assert.equal(streamed.text, 'hi');
  assert.equal((deltas[0] as { readonly id?: string } | undefined)?.id, 'item_9');
});

test('ResponsesModel.stream：只有 [DONE] 无终态事件即 fail-closed', async () => {
  stubFetch(() => sseResponse(['data: {"type":"response.output_text.delta","delta":"half"}', 'data: [DONE]']));
  const model = new ResponsesModel({
    baseUrl: 'http://model.test',
    apiKey: 'key',
    model: 'responses-test',
    requestTimeoutMs: 0,
  });
  await assert.rejects(
    () => model.stream(requestOf([userMessage('hi')]), { onText: () => undefined }),
    /不完整/u,
  );
});

test('GeminiModel：守卫已武装的 generate/stream、无 content.parts 的候选与未知结束原因', async () => {
  stubFetch(() => jsonResponse({ candidates: [{ finishReason: 'STOP' }] }));
  const model = new GeminiModel({ apiKey: 'key', model: 'gemini-test', timeoutMs: 60_000 });
  const output = await model.generate(requestOf([userMessage('hi')]));
  assert.deepEqual(output, { finishReason: 'stop' });

  stubFetch(() =>
    sseResponse([
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hi' }] } }] })}`,
      `data: ${JSON.stringify({ candidates: [{ finishReason: 'STOP' }] })}`,
      'data: [DONE]',
    ]),
  );
  calls.length = 0;
  const streamed = await model.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(streamed.text, 'hi');
  assert.equal(streamed.finishReason, 'stop');
  assert.ok(calls[0]?.init?.signal !== undefined);
});

test('ResponsesInput：无工具调用的 assistant 走普通项序列化', () => {
  assert.deepEqual(ResponsesInput.itemsOf({ role: 'assistant', content: 'plain' }), [
    { role: 'assistant', content: 'plain' },
  ]);
});

test('ModelResponseShape.read：响应体读取层错误经 catch/finally 收敛为结构化失败', async () => {
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.error(new Error('socket reset'));
    },
  });
  await assert.rejects(
    () => ModelResponseShape.read(new Response(body, { status: 200 }), 'Probe'),
    // R3-U7：读取层失败与「JSON 畸形」分开归因（读取失败 ≠ 形状非法）。
    /响应体读取失败/u,
  );
});

// ------------------------------ RetryingModel ------------------------------

const outputOf = (text: string, usage?: ModelOutput['usage']): ModelOutput => ({
  text,
  ...(usage === undefined ? {} : { usage }),
});

test('RetryingModel：流式工具增量即冻结 / 无 signal 透传 / 截止时间与已放弃余量', async () => {
  const noDelay = async (): Promise<void> => undefined;
  const toolStreaming: ModelPort = {
    name: 'tool-stream',
    generate: async () => outputOf('gen'),
    stream: async (_request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> => {
      callbacks.onToolInput?.({ id: 'c1', name: 'do', partialJson: '{}' });
      throw new ModelCallError('after-delivery', { status: 500, retryable: true });
    },
  };
  const frozen = new RetryingModel(toolStreaming, { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 }, noDelay);
  await assert.rejects(
    () =>
      frozen.stream!(requestOf([userMessage('hi')]), {
        onText: () => undefined,
        onToolInput: () => undefined,
      }),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );

  const statuslessStream: ModelPort = {
    name: 'statusless-stream',
    generate: async () => outputOf('gen'),
    stream: async (_request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> => {
      callbacks.onText('partial');
      throw new ModelCallError('no-status', { retryable: true });
    },
  };
  await assert.rejects(
    () =>
      new RetryingModel(
        statuslessStream,
        { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 },
        noDelay,
      ).stream!(requestOf([userMessage('hi')]), { onText: () => undefined }),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );

  let failingAttempts = 0;
  const usageThenOk: ModelPort = {
    name: 'usage-then-ok',
    generate: async () => {
      failingAttempts += 1;
      if (failingAttempts === 1) {
        throw new ModelCallError('first-busy', {
          status: 503,
          retryable: true,
          usage: { promptTokens: 4, completionTokens: 1, totalTokens: 5 },
        });
      }
      return outputOf('recovered', { promptTokens: 4, completionTokens: 2, totalTokens: 6 });
    },
  };
  const merged = await new RetryingModel(
    usageThenOk,
    { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 },
    noDelay,
  ).generate(requestOf([userMessage('hi')]));
  assert.equal(merged.text, 'recovered');
  assert.equal(merged.attempts, 2);

  const controller = new AbortController();
  const signalStream: ModelPort = {
    name: 'signal-stream',
    generate: async () => outputOf('gen'),
    stream: async (request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> => {
      assert.ok(request.signal !== undefined);
      callbacks.onText('s');
      return outputOf('s');
    },
  };
  const withSignal = new RetryingModel(
    signalStream,
    { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 },
    noDelay,
  );
  const streamed = await withSignal.stream!(
    requestOf([userMessage('hi')], { signal: controller.signal }),
    { onText: () => undefined },
  );
  assert.equal(streamed.text, 's');

  const plain: ModelPort = { name: 'plain', generate: async () => outputOf('ok', { promptTokens: 1, completionTokens: 2, totalTokens: 3 }) };
  const retrying = new RetryingModel(plain, { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 }, noDelay);
  const signalFree = await retrying.generate(requestOf([userMessage('hi')]));
  assert.equal(signalFree.text, 'ok');
  assert.equal(signalFree.attempts, 1);

  const deadline = new RetryingModel(
    plain,
    { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: 0, maxElapsedMs: 60_000 },
    noDelay,
  );
  assert.equal((await deadline.generate(requestOf([userMessage('hi')]))).text, 'ok');

  const deadlineWithSignal = new RetryingModel(
    plain,
    { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: 0, maxElapsedMs: 60_000 },
    noDelay,
  );
  const deadlineController = new AbortController();
  assert.equal(
    (
      await deadlineWithSignal.generate(
        requestOf([userMessage('hi')], { signal: deadlineController.signal }),
      )
    ).text,
    'ok',
  );

  let attempts = 0;
  const structuredRetryable: ModelPort = {
    name: 'structured',
    generate: async () => {
      attempts += 1;
      throw new ModelCallError('busy', { status: 503, retryable: true });
    },
  };
  const exhausted = new RetryingModel(
    structuredRetryable,
    { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 },
    noDelay,
  );
  await assert.rejects(
    () => exhausted.generate(requestOf([userMessage('hi')])),
    (error: unknown) =>
      error instanceof ModelCallError && error.attemptsExhausted === true && error.status === 503,
  );
  assert.equal(attempts, 2);

  const plainRetryable: ModelPort = {
    name: 'plain-retryable',
    generate: async () => {
      throw Object.assign(new Error('network wobble'), { retryable: true });
    },
  };
  await assert.rejects(
    () =>
      new RetryingModel(
        plainRetryable,
        { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 },
        noDelay,
      ).generate(requestOf([userMessage('hi')])),
    (error: unknown) => error instanceof ModelCallError && error.retryable === true,
  );
});

// ------------------------------ ModelRouter ------------------------------

const adapterOf = (output: ModelOutput, withStream = true): ModelPort => {
  const base: ModelPort = { name: 'adapter', generate: async () => output };
  if (!withStream) return base;
  return {
    ...base,
    stream: async (_request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> => {
      callbacks.onText(output.text ?? '');
      return output;
    },
  };
};

const usage = { promptTokens: 10, completionTokens: 2, totalTokens: 12 } as const;

test('ModelRouter：usage 记为已用量，by-context 取无上限窗口为基准', async () => {
  const router = new ModelRouter({
    strategy: 'round-robin',
    entries: [{ adapter: adapterOf(outputOf('A', usage)), model: 'a' }],
  });
  assert.equal((await router.generate(requestOf([userMessage('hi')]))).text, 'A');
  const streamed = await router.stream(requestOf([userMessage('hi')]), { onText: () => undefined });
  assert.equal(streamed.text, 'A');

  const leastCost = new ModelRouter({
    strategy: 'by-context',
    entries: [
      { adapter: adapterOf(outputOf('U', usage)), model: 'unlimited' },
      { adapter: adapterOf(outputOf('B', usage)), model: 'big', maxContextTokens: 100_000 },
    ],
  });
  assert.equal((await leastCost.generate(requestOf([userMessage('hi')]))).text, 'B');
  assert.match(leastCost.routeReason, /by-context/u);

  const fallback = new ModelRouter({
    strategy: 'health-fallback',
    entries: [{ adapter: adapterOf(outputOf('H', usage)), model: 'h' }],
  });
  assert.equal((await fallback.generate(requestOf([userMessage('hi')]))).text, 'H');
});
