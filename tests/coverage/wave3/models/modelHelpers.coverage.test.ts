/**
 * 覆盖率补测（wave3 / models）：线体解析/守卫/用量/提示缓存/消息形状/参数解析等共享零件。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelMessage, ModelRequest, StreamCallbacks } from '../../../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../../../src/contracts/ports/model/model.ts';
import { AnthropicCacheBreakpoints } from '../../../../src/kernel/adapters/model/anthropicCacheBreakpoints.ts';
import { AnthropicThinking } from '../../../../src/kernel/adapters/model/anthropicThinking.ts';
import { AnthropicUsage } from '../../../../src/kernel/adapters/model/anthropicUsage.ts';
import { ModelHttpErrors } from '../../../../src/kernel/adapters/model/modelHttpErrors.ts';
import { ModelReasoningEfforts } from '../../../../src/kernel/adapters/model/modelReasoningEfforts.ts';
import { ModelRequestGuard } from '../../../../src/kernel/adapters/model/modelRequestGuard.ts';
import { ModelResponseFormats } from '../../../../src/kernel/adapters/model/modelResponseFormats.ts';
import { ModelResponseShape } from '../../../../src/kernel/adapters/model/modelResponseShape.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { PromptCacheUsageReader } from '../../../../src/kernel/adapters/model/promptCacheUsageReader.ts';
import { RequestStallGuard } from '../../../../src/kernel/adapters/model/requestStallGuard.ts';
import { CircuitBreakingModel } from '../../../../src/kernel/adapters/model/circuitBreakingModel.ts';
import { RoutePricing } from '../../../../src/kernel/adapters/model/routePricing.ts';
import '../../../../src/kernel/adapters/model/anthropicModel/anthropicResponse.ts';
import '../../../../src/kernel/adapters/model/anthropicModel/anthropicStreamEvent.ts';
import { CircuitBreaker } from '../../../../src/kernel/util/concurrency/circuitBreaker.ts';
import { ResponsesStreamAccumulator } from '../../../../src/kernel/adapters/model/responsesStreamAccumulator.ts';
import { SseFrames } from '../../../../src/kernel/adapters/model/sseFrames.ts';
import { SseParser } from '../../../../src/kernel/adapters/model/sseParser.ts';
import { StreamCompleteness } from '../../../../src/kernel/adapters/model/streamCompleteness.ts';
import { ToolArgumentParser } from '../../../../src/kernel/adapters/model/toolArgumentParser.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

const requestOf = (messages: readonly ModelMessage[] = [{ role: 'user', content: 'hi' }]): ModelRequest => ({
  messages,
  tools: [],
});

const callbacksOf = (): { callbacks: StreamCallbacks; texts: string[]; tools: unknown[] } => {
  const texts: string[] = [];
  const tools: unknown[] = [];
  return {
    texts,
    tools,
    callbacks: {
      onText: (text) => texts.push(text),
      onToolInput: (delta) => tools.push(delta),
    },
  };
};

// --------------------------- AnthropicCacheBreakpoints ---------------------------

test('AnthropicCacheBreakpoints：候选位置/预算窗口/字符串与 block 断点', () => {
  const planner = new AnthropicCacheBreakpoints();
  const empty = planner.plan([], false);
  assert.equal(empty.messageBreakpoints, 0);
  assert.equal(empty.systemBreakpoint, false);

  const messages = [
    { role: 'user', content: 'first' },
    { role: 'assistant', content: 'reply' },
    { role: 'user', content: '' },
    { role: 'user', content: [] },
    { role: 'user', content: [{ type: 'text', text: '' }, { type: 'image', source: {} }] },
    { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] },
    { role: 'user', content: 'latest' },
  ] as const;
  const plan = planner.plan(messages, true);
  assert.equal(plan.systemBreakpoint, true);
  assert.equal(plan.messageBreakpoints, 2);
  const planned = plan.messages;
  assert.equal(planned[0]?.['content'] instanceof Array, true);
  assert.deepEqual(
    (planned[0]?.['content'] as readonly Record<string, unknown>[])[0]?.['cache_control'],
    { type: 'ephemeral' },
  );
  const blockContent = planned[5]?.['content'] as readonly Record<string, unknown>[];
  assert.equal(blockContent[0]?.['cache_control'], undefined);
  assert.deepEqual(blockContent[1]?.['cache_control'], { type: 'ephemeral' });
  assert.equal(planned[6]?.['content'], 'latest');
  assert.equal(planned[1], messages[1]);
  assert.equal(planned[4], messages[4]);

  const noSystem = planner.plan(
    [
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b' },
      { role: 'user', content: 'c' },
      { role: 'user', content: 'd' },
      { role: 'user', content: 'e' },
      { role: 'user', content: 'latest' },
    ],
    false,
  );
  assert.equal(noSystem.messageBreakpoints, 4);
  assert.equal(noSystem.systemBreakpoint, false);

  const oneCandidate = planner.plan([{ role: 'user', content: 'only' }], false);
  assert.equal(oneCandidate.messageBreakpoints, 0);
  assert.equal(oneCandidate.messages[0]?.['content'], 'only');
});

// ------------------------------- AnthropicThinking -------------------------------

test('AnthropicThinking：parse 与 wireBlocks 分支', () => {
  assert.deepEqual(AnthropicThinking.parse([]), {});
  assert.deepEqual(
    AnthropicThinking.parse([
      { type: 'text' },
      { type: 'thinking', thinking: '' },
      { type: 'thinking', thinking: 'a', signature: 's1' },
      { type: 'thinking', signature: 's2' },
    ]),
    { thinking: 'a', signature: 's2' },
  );
  const message = (extra: Partial<ModelMessage>): ModelMessage => ({ role: 'assistant', content: '', ...extra });
  assert.equal(AnthropicThinking.wireBlocks(message({})), undefined);
  assert.equal(AnthropicThinking.wireBlocks({ role: 'user', content: 'x' }), undefined);
  assert.deepEqual(
    AnthropicThinking.wireBlocks(message({ thinking: { text: 'plan', signature: 'sig' }, content: 'body' })),
    [
      { type: 'thinking', thinking: 'plan', signature: 'sig' },
      { type: 'text', text: 'body' },
    ],
  );
  assert.deepEqual(
    AnthropicThinking.wireBlocks(message({ thinking: { signature: 'sig' }, content: 'body' })),
    [{ type: 'text', text: 'body' }],
  );
  assert.equal(AnthropicThinking.wireBlocks(message({ thinking: { signature: 'sig' } })), undefined);
});

// ------------------------------- AnthropicUsage -------------------------------

test('AnthropicUsage：toModelUsage/observe 的缺省与缓存口径', () => {
  assert.equal(AnthropicUsage.toModelUsage(undefined, undefined), undefined);
  assert.equal(AnthropicUsage.toModelUsage({}, undefined), undefined);
  assert.deepEqual(AnthropicUsage.toModelUsage({ input_tokens: 0 }, undefined), {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  });
  assert.deepEqual(
    AnthropicUsage.toModelUsage(
      { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 5 },
      5,
    ),
    {
      promptTokens: 18,
      completionTokens: 2,
      totalTokens: 20,
      cachedPromptTokens: 5,
      cacheCreationPromptTokens: 3,
      cacheWritePromptTokens: 3,
    },
  );
  const state: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number } = {
    input_tokens: 1,
  };
  AnthropicUsage.observe(
    {
      message: { usage: { input_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 } },
    },
    state,
  );
  AnthropicUsage.observe({ usage: { output_tokens: 5 } }, state);
  assert.deepEqual(state, {
    input_tokens: 2,
    cache_creation_input_tokens: 3,
    cache_read_input_tokens: 4,
    output_tokens: 5,
  });
  AnthropicUsage.observe({}, state);
  assert.equal(state.input_tokens, 2);
  const partialState = { input_tokens: 9, output_tokens: 8, cache_creation_input_tokens: 7, cache_read_input_tokens: 6 };
  AnthropicUsage.observe({ message: { usage: {} }, usage: {} }, partialState);
  assert.deepEqual(partialState, {
    input_tokens: 9,
    output_tokens: 8,
    cache_creation_input_tokens: 7,
    cache_read_input_tokens: 6,
  });
});

// ------------------------------- PromptCacheUsageReader -------------------------------

test('PromptCacheUsageReader：三家字段/缺失与非法值区分', () => {
  const reader = new PromptCacheUsageReader();
  assert.equal(reader.readOpenAiCompatible(null), undefined);
  assert.equal(reader.readOpenAiCompatible([]), undefined);
  assert.equal(reader.readOpenAiCompatible('x'), undefined);
  assert.equal(reader.readOpenAiCompatible({}), undefined);
  assert.equal(reader.readOpenAiCompatible({ prompt_tokens_details: { cached_tokens: 3 } }), 3);
  assert.equal(reader.readOpenAiCompatible({ prompt_cache_hit_tokens: 4 }), 4);
  assert.equal(reader.readOpenAiCompatible({ prompt_tokens_details: { cached_tokens: 3.6 } }), 4);
  assert.equal(reader.readOpenAiCompatible({ prompt_cache_hit_tokens: -1 }), undefined);
  assert.equal(reader.readResponses({ input_tokens_details: { cached_tokens: 2 } }), 2);
  assert.equal(reader.readResponses({}), undefined);
  assert.equal(reader.readResponses(undefined), undefined);
  assert.equal(reader.readAnthropic({ cache_read_input_tokens: 7 }), 7);
  assert.equal(reader.readAnthropic({}), undefined);
  assert.equal(reader.readAnthropic([]), undefined);
});

// ------------------------------- ModelResponseShape -------------------------------

test('ModelResponseShape：读取/错误信封/数组与对象守卫', async () => {
  const ok = await ModelResponseShape.read(
    new Response(JSON.stringify({ value: 1 }), { status: 200 }),
    'provider',
  );
  assert.deepEqual(ok.body, { value: 1 });
  assert.equal(ok.text, '{"value":1}');

  await assert.rejects(
    () => ModelResponseShape.read(new Response(null, { status: 200 }), 'provider'),
    (error: unknown) => error instanceof ModelCallError && /不是合法 JSON/u.test(error.message),
  );

  const invalidJson = new Response('not-json', { status: 200 });
  await assert.rejects(
    () => ModelResponseShape.read(invalidJson, 'provider'),
    (error: unknown) =>
      error instanceof ModelCallError && error.status === 200 && error.retryable === false,
  );

  const scalar = await ModelResponseShape.read(new Response('42', { status: 200 }), 'provider');
  assert.equal(scalar.body, 42);

  for (const body of [
    { error: 'string error' },
    { error: '' },
    { error: {} },
    { error: { type: 'x', code: 42, message: 'm' } },
    { error: { type: 'x' } },
    { error: [1] },
    { error: 42 },
  ]) {
    await assert.rejects(
      () => ModelResponseShape.read(new Response(JSON.stringify(body), { status: 200 }), 'provider'),
      (error: unknown) => error instanceof ModelCallError && /错误信封/u.test(error.message),
    );
  }

  assert.deepEqual(ModelResponseShape.requireArrayField({ list: [{}] }, 'list', 'p', 't'), [{}]);
  assert.throws(() => ModelResponseShape.requireArrayField({}, 'list', 'p', 't'), /缺少必填数组字段/u);
  assert.throws(() => ModelResponseShape.requireArrayField(null, 'list', 'p', 't'), /缺少必填数组字段/u);
  assert.throws(() => ModelResponseShape.requireObjectField(null, 'object', 'p', 't'), /缺少必填对象字段/u);
  assert.throws(() => ModelResponseShape.requireArrayField({ list: 'x' }, 'list', 'p', 't'), /缺少必填数组字段/u);
  assert.throws(() => ModelResponseShape.requireArrayField({ list: [] }, 'list', 'p', 't'), /为空数组/u);
  assert.throws(() => ModelResponseShape.requireArrayField({ list: [null] }, 'list', 'p', 't'), /含非对象元素/u);
  assert.deepEqual(ModelResponseShape.requireObjectField({ object: { a: 1 } }, 'object', 'p', 't'), { a: 1 });
  assert.throws(() => ModelResponseShape.requireObjectField({ object: null }, 'object', 'p', 't'), /缺少必填对象字段/u);
  assert.throws(() => ModelResponseShape.requireObjectField({ object: [] }, 'object', 'p', 't'), /缺少必填对象字段/u);

  const hugeChunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const huge = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (sent >= 33) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(hugeChunk);
    },
  });
  await assert.rejects(
    () => ModelResponseShape.read(new Response(huge, { status: 200 }), 'provider'),
    (error: unknown) => error instanceof ModelCallError && /超过上限/u.test(error.message),
  );

  const broken = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.error(new Error('read broken'));
    },
  });
  await assert.rejects(
    () => ModelResponseShape.read(new Response(broken, { status: 200 }), 'provider'),
    // R3-U7：读取层错误不再谎称「不是合法 JSON」（归因为「响应体读取失败」，不可重试）。
    (error: unknown) => error instanceof ModelCallError && /响应体读取失败/u.test(error.message),
  );
});

// ------------------------------- ModelHttpErrors -------------------------------

test('ModelHttpErrors：Retry-After/状态分类/400 dump/流中错误映射', async () => {
  assert.equal(ModelHttpErrors.retryableOf(429), true);
  assert.equal(ModelHttpErrors.retryableOf(408), true);
  assert.equal(ModelHttpErrors.retryableOf(409), true);
  assert.equal(ModelHttpErrors.retryableOf(500), true);
  assert.equal(ModelHttpErrors.retryableOf(599), true);
  assert.equal(ModelHttpErrors.retryableOf(400), false);
  assert.equal(ModelHttpErrors.retryableOf(600), false);

  assert.equal(ModelHttpErrors.parseRetryAfter('2'), 2000);
  assert.equal(ModelHttpErrors.parseRetryAfter(' 2.4 '), 2400);
  assert.equal(ModelHttpErrors.parseRetryAfter('999999'), ModelHttpErrors.MAX_RETRY_AFTER_MS);
  assert.equal(ModelHttpErrors.parseRetryAfter('garbage'), undefined);
  const date = new Date(Date.now() + 10_000).toUTCString();
  const parsedDate = ModelHttpErrors.parseRetryAfter(date);
  assert.equal(typeof parsedDate, 'number');
  assert.equal(parsedDate !== undefined && parsedDate <= ModelHttpErrors.MAX_RETRY_AFTER_MS, true);
  assert.equal(ModelHttpErrors.parseRetryAfter(new Date(Date.now() - 10_000).toUTCString()), 0);

  const response = new Response(JSON.stringify({ error: 'busy' }), {
    status: 429,
    headers: { 'retry-after': '1' },
  });
  const error = await ModelHttpErrors.from(response, 'label', {
    messages: [
      { role: 'assistant', content: 'text', reasoningContent: 'reason', toolCalls: [], toolCallId: 'id' },
      { role: 'user', content: 42 as never },
    ],
    tools: [],
  });
  assert.equal(error.status, 429);
  assert.equal(error.retryable, true);
  assert.equal(error.retryAfterMs, 1000);
  assert.match(error.responseBody ?? '', /busy/u);

  const unreadable = {
    status: 500,
    headers: new Headers(),
    text: async () => {
      throw new Error('body broken');
    },
  } as unknown as Response;
  const unreadableError = await ModelHttpErrors.from(unreadable, 'label');
  assert.match(unreadableError.responseBody ?? '', /<unreadable>/u);

  const dump = ModelHttpErrors.requestDump({
    messages: [
      { role: 'assistant', content: 'text', reasoningContent: 'reason', toolCalls: [], toolCallId: 'id' },
      { role: 'user', content: 42 as never },
    ],
    tools: [],
  });
  assert.equal(dump[0]?.['hasReasoning'], 'len=6');
  assert.equal(dump[1]?.['hasReasoning'], 'NO');
  assert.equal(dump[0]?.['toolCalls'], 0);
  assert.equal(dump[0]?.['toolCallId'], 'id');

  const mappings: readonly [string, string, number][] = [
    ['invalid request', '', 400],
    ['authentication', '', 401],
    ['forbidden', '', 403],
    ['quota exceeded', '', 402],
    ['overloaded_error', 'busy', 529],
    ['rate limit', '', 429],
    ['timeout', '', 504],
    ['other', '', 500],
  ];
  for (const [type, message, expected] of mappings) {
    assert.equal(ModelHttpErrors.streamError('p', type, message).status, expected);
  }
  assert.equal(
    ModelHttpErrors.streamError('p', 'rate limit', '').message.includes('流中错误'),
    true,
  );
});

// ------------------------------- SseParser / SseFrames -------------------------------

test('SseParser：LF/CRLF/CR 分帧、多 data 行、event、残余与取消', async () => {
  const parser = new SseParser();
  const events: { event: string; data: string }[] = [];
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(encoder.encode('event: custom\r\ndata: a\r\ndata:  b\r\n\r\n'));
      controller.enqueue(encoder.encode('data: c\r\r'));
      controller.enqueue(encoder.encode('data: tail'));
      controller.close();
    },
  });
  await parser.read(stream, (event) => events.push(event));
  assert.deepEqual(events, [
    { event: 'custom', data: 'a\n b' },
    { event: 'message', data: 'c' },
    { event: 'message', data: 'tail' },
  ]);

  const blank: unknown[] = [];
  await parser.read(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(encoder.encode('\n\n\ndata: x\n\n'));
        controller.close();
      },
    }),
    (event) => blank.push(event),
  );
  assert.deepEqual(blank, [{ event: 'message', data: 'x' }]);

  let cancelled = false;
  const failing = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(encoder.encode('data: x\n\n'));
    },
    cancel: () => {
      cancelled = true;
    },
  });
  await assert.rejects(
    () =>
      parser.read(failing, () => {
        throw new Error('handler failed');
      }),
    /handler failed/u,
  );
  assert.equal(cancelled, true);

  const big = new Uint8Array(17 * 1024 * 1024).fill(0x61);
  await assert.rejects(
    () =>
      parser.read(
        new ReadableStream<Uint8Array>({
          start: (controller) => {
            controller.enqueue(big);
            controller.close();
          },
        }),
        () => undefined,
      ),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );

  assert.deepEqual(SseFrames.parse('{"a":1}', 'p'), { a: 1 });
  assert.throws(() => SseFrames.parse('not-json', 'p'), (error: unknown) => {
    assert.ok(error instanceof ModelCallError);
    assert.equal(error.retryable, false);
    assert.match(error.message, /流帧不是合法 JSON/u);
    return true;
  });
});

// ------------------------------- StreamCompleteness -------------------------------

test('StreamCompleteness：终止标记/结束原因/断流', () => {
  assert.doesNotThrow(() => StreamCompleteness.assertComplete({ terminal: true }, 'p'));
  assert.doesNotThrow(() =>
    StreamCompleteness.assertComplete({ terminal: false, finishReason: 'stop' }, 'p'),
  );
  assert.throws(
    () => StreamCompleteness.assertComplete({ terminal: false }, 'p'),
    (error: unknown) =>
      error instanceof ModelCallError && error.retryable === false && /不完整/u.test(error.message),
  );
});

// ------------------------------- ToolArgumentParser -------------------------------

test('ToolArgumentParser：合法/修复/不可修复/结构层尾逗号', () => {
  assert.deepEqual(ToolArgumentParser.parse('{"a":1}'), { a: 1 });
  assert.deepEqual(ToolArgumentParser.parseDetailed('```json\n{"a":1}\n```'), {
    arguments: { a: 1 },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed("{'a':1}"), {
    arguments: { a: 1 },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":1,}'), {
    arguments: { a: 1 },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"text":"a, }b",}'), {
    arguments: { text: 'a, }b' },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":"unterminated'), {
    arguments: { a: 'unterminated' },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":[1,2'), {
    arguments: { a: [1, 2] },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":1]'), {
    arguments: {},
    error: '工具参数不是合法 JSON（长度 7）；原始片段：{"a":1]',
    // R4/p03-3（另一批次，同文件并发修改）：解析失败同时给机读码。
    errorCode: 'invalid-arguments',
  });
  // R3-U3：空参数串 = 「没有参数」，不是解析失败（旧实现把它判成 parseError，无参工具的
  // 合法调用会被执行器 fail-closed 拒掉）。
  assert.deepEqual(ToolArgumentParser.parseDetailed(''), { arguments: {} });
  assert.deepEqual(ToolArgumentParser.parseDetailed('   '), { arguments: {} });
  assert.equal(ToolArgumentParser.parseDetailed('[]').arguments !== undefined, true);
  assert.equal(ToolArgumentParser.parseDetailed('42').error !== undefined, true);
  assert.equal(ToolArgumentParser.parse('not-json').name, undefined);
});

// ------------------------------- ModelReasoningEfforts -------------------------------

test('ModelReasoningEfforts：四通路映射/预算/未知档 fail-closed', () => {
  assert.equal(ModelReasoningEfforts.toOpenAiChat(undefined), undefined);
  assert.equal(ModelReasoningEfforts.toOpenAiChat(''), undefined);
  assert.deepEqual(ModelReasoningEfforts.toOpenAiChat('high'), { reasoning_effort: 'high' });
  assert.equal(ModelReasoningEfforts.toResponses(undefined), undefined);
  assert.deepEqual(ModelReasoningEfforts.toResponses('low'), { reasoning: { effort: 'low' } });
  assert.equal(ModelReasoningEfforts.toOllama(undefined), undefined);
  assert.deepEqual(ModelReasoningEfforts.toOllama('none'), { think: false });
  assert.deepEqual(ModelReasoningEfforts.toOllama('high'), { think: true });
  assert.equal(ModelReasoningEfforts.toAnthropic(undefined), undefined);
  assert.equal(ModelReasoningEfforts.toAnthropic('none'), undefined);
  assert.deepEqual(ModelReasoningEfforts.toAnthropic('minimal'), {
    thinking: { type: 'enabled', budget_tokens: 1024 },
  });
  assert.throws(() => ModelReasoningEfforts.toAnthropic('unknown'), /无法把 reasoningEffort/u);
  assert.equal(ModelReasoningEfforts.anthropicMaxTokens(undefined, undefined), 4096);
  assert.equal(ModelReasoningEfforts.anthropicMaxTokens('high', 1000), 17_408);
  assert.equal(ModelReasoningEfforts.anthropicMaxTokens('high', 100_000), 100_000);
  assert.equal(ModelReasoningEfforts.ANTHROPIC_BUDGET_ORDER.length, 6);
});

// ------------------------------- ModelResponseFormats -------------------------------

test('ModelResponseFormats：五通路结构化输出映射与命名校验', () => {
  assert.equal(ModelResponseFormats.toOpenAiChat(undefined), undefined);
  assert.equal(ModelResponseFormats.toOpenAiChat({ kind: 'text' }), undefined);
  assert.deepEqual(ModelResponseFormats.toOpenAiChat({ kind: 'json-object' }), { type: 'json_object' });
  assert.deepEqual(
    ModelResponseFormats.toOpenAiChat({
      kind: 'json-schema',
      name: 'out',
      schema: { type: 'object' },
      strict: true,
    }),
    {
      type: 'json_schema',
      json_schema: { name: 'out', schema: { type: 'object' }, strict: true },
    },
  );
  assert.deepEqual(
    ModelResponseFormats.toOpenAiChat({ kind: 'json-schema', name: 'out', schema: {} }),
    { type: 'json_schema', json_schema: { name: 'out', schema: {} } },
  );
  assert.throws(
    () =>
      ModelResponseFormats.toOpenAiChat({ kind: 'json-schema', name: 'bad name!', schema: {} }),
    /name 不合规/u,
  );

  assert.equal(ModelResponseFormats.toResponsesText(undefined), undefined);
  assert.equal(ModelResponseFormats.toResponsesText({ kind: 'text' }), undefined);
  assert.deepEqual(ModelResponseFormats.toResponsesText({ kind: 'json-object' }), {
    format: { type: 'json_object' },
  });
  assert.deepEqual(
    ModelResponseFormats.toResponsesText({ kind: 'json-schema', name: 'out', schema: {}, strict: true }),
    { format: { type: 'json_schema', name: 'out', schema: {}, strict: true } },
  );
  assert.deepEqual(
    ModelResponseFormats.toResponsesText({ kind: 'json-schema', name: 'out', schema: {} }),
    { format: { type: 'json_schema', name: 'out', schema: {} } },
  );
  assert.throws(
    () =>
      ModelResponseFormats.toResponsesText({ kind: 'json-schema', name: '！', schema: {} }),
    /name 不合规/u,
  );

  assert.equal(ModelResponseFormats.toAnthropicForcedTool(undefined), undefined);
  assert.equal(ModelResponseFormats.toAnthropicForcedTool({ kind: 'text' }), undefined);
  const forcedObject = ModelResponseFormats.toAnthropicForcedTool({ kind: 'json-object' });
  assert.equal(forcedObject?.tool['name'], 'structured_output');
  const forcedSchema = ModelResponseFormats.toAnthropicForcedTool({
    kind: 'json-schema',
    name: 'out',
    schema: { type: 'object' },
  });
  assert.deepEqual(forcedSchema?.toolChoice, { type: 'tool', name: 'out' });
  assert.deepEqual(forcedSchema?.tool['input_schema'], { type: 'object' });

  assert.equal(ModelResponseFormats.toOllamaFormat(undefined), undefined);
  assert.equal(ModelResponseFormats.toOllamaFormat({ kind: 'text' }), undefined);
  assert.equal(ModelResponseFormats.toOllamaFormat({ kind: 'json-object' }), 'json');
  assert.deepEqual(
    ModelResponseFormats.toOllamaFormat({ kind: 'json-schema', name: 'out', schema: { type: 'object' } }),
    { type: 'object' },
  );
});

// ------------------------------- RoutePricing / CircuitBreaking -------------------------------

test('RoutePricing：合并表/最长前缀/未定价登记；CircuitBreakingModel 透传与开路', async () => {
  assert.equal(RoutePricing.resolve('gpt-4o', new Map(), { inputPer1M: 1, outputPer1M: 1 }).source, 'fallback');
  assert.deepEqual(RoutePricing.mergeRoutePricing().size > 0, true);
  const merged = RoutePricing.mergeRoutePricing({
    custom: { inputPer1M: 9, outputPer1M: 9 },
  });
  assert.equal(merged.get('custom')?.inputPer1M, 9);
  assert.equal(RoutePricing.unpricedDefaultFor('qwen-plus')?.key, 'qwen');
  assert.equal(RoutePricing.unpricedDefaultFor('unknown-model'), null);

  const breaker = new CircuitBreaker('model-test', { failureThreshold: 1, openMs: 0 });
  const inner = {
    name: 'inner',
    generate: async () => ({ text: 'ok' }),
    stream: async (_request: ModelRequest, callbacks: StreamCallbacks) => {
      callbacks.onText('stream');
      return { text: 'stream' };
    },
  };
  const guarded = new CircuitBreakingModel(inner, breaker);
  assert.equal(guarded.name, 'inner');
  assert.equal((await guarded.generate(requestOf())).text, 'ok');
  assert.equal(
    (await guarded.stream?.(requestOf(), { onText: () => undefined }))?.text,
    'stream',
  );

  let fail = true;
  const failing = new CircuitBreakingModel(
    {
      name: 'failing',
      generate: async () => {
        if (fail) throw new Error('down');
        return { text: 'recovered' };
      },
    },
    new CircuitBreaker('failing-test', { failureThreshold: 1, openMs: 60_000 }),
  );
  await assert.rejects(() => failing.generate(requestOf()), /down/u);
  fail = false;
  await assert.rejects(() => failing.generate(requestOf()));
});

// ------------------------------- SseParser / ToolArgumentParser 补充分支 -------------------------------

test('SseParser：无前导空格的 data 字段；ToolArgumentParser 的转义/尾逗号边界', async () => {
  const events: unknown[] = [];
  const encoder = new TextEncoder();
  await new SseParser().read(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(encoder.encode('data:x\n\n'));
        controller.close();
      },
    }),
    (event) => events.push(event),
  );
  assert.deepEqual(events, [{ event: 'message', data: 'x' }]);

  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":1, }'), {
    arguments: { a: 1 },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":1,}'), {
    arguments: { a: 1 },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":"x\\"'), {
    arguments: { a: 'x"' },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":1,'), {
    arguments: { a: 1 },
    repaired: true,
  });
  assert.deepEqual(ToolArgumentParser.parseDetailed('{"a":"x'), {
    arguments: { a: 'x' },
    repaired: true,
  });
});

// ------------------------------- ResponsesStreamAccumulator 补充分支 -------------------------------

test('ResponsesStreamAccumulator：非对象 error/非字符串 type/无工具项的参数增量', () => {
  const accumulator = new ResponsesStreamAccumulator(callbacksOf().callbacks);
  accumulator.handle({
    event: 'message',
    data: JSON.stringify({ type: 'response.function_call_arguments.delta', delta: '{"a":1}' }),
  });
  accumulator.handle({ event: 'message', data: JSON.stringify({ type: 42, delta: 'x' }) });
  assert.throws(
    () =>
      accumulator.handle({
        event: 'message',
        data: JSON.stringify({ type: 'error', error: 'string error' }),
      }),
    (error: unknown) => error instanceof ModelCallError && error.status === 500,
  );
  assert.equal(accumulator.textOf(), '');
});


test('ModelRequestGuard/RequestStallGuard：解析/开守卫/超时归类/外部取消/释放', async () => {
  const original = KernelEnv.current()['ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS'];
  try {
    delete process.env['ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS'];
    assert.equal(ModelRequestGuard.resolveTimeoutMs(), 300_000);
    process.env['ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS'] = '2500';
    assert.equal(ModelRequestGuard.resolveTimeoutMs(), 2500);
    process.env['ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS'] = 'not-a-number';
    assert.equal(ModelRequestGuard.resolveTimeoutMs(), 300_000);
    process.env['ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS'] = '   ';
    assert.equal(ModelRequestGuard.resolveTimeoutMs(), 300_000);
  } finally {
    if (original === undefined) delete process.env['ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS'];
    else process.env['ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS'] = original;
  }
  assert.equal(ModelRequestGuard.resolveTimeoutMs(0), 0);

  const zero = new ModelRequestGuard(0);
  assert.equal(zero.open(requestOf()), undefined);
  const controller = new AbortController();
  const withSignal = zero.open({ ...requestOf(), signal: controller.signal });
  assert.ok(withSignal !== undefined);

  const normal = new ModelRequestGuard(100);
  assert.ok(normal.open(requestOf()) !== undefined);
  const untouched = new Error('untouched');
  assert.equal(normal.wrap(untouched, undefined, 'label'), untouched);

  const idle = new RequestStallGuard(5);
  assert.equal(idle.timedOut, false);
  await sleep(15);
  assert.equal(idle.timedOut, true);
  assert.equal(idle.signal.aborted, true);
  idle.touch();
  idle.dispose();

  const wrapped = normal.wrap(new Error('x'), idle, '请求');
  assert.equal(wrapped instanceof ModelCallError && wrapped.retryable, true);
  const structured = new ModelCallError('structured', { retryable: false });
  assert.equal(normal.wrap(structured, idle, '请求'), structured);
  const notTimedOut = new RequestStallGuard(0);
  assert.equal((normal.wrap(new Error('x'), notTimedOut, '请求') as Error).message, 'x');

  const external = new AbortController();
  const forwarded = new RequestStallGuard(0, external.signal);
  assert.equal(forwarded.signal.aborted, false);
  external.abort('reason');
  assert.equal(forwarded.signal.aborted, true);
  forwarded.dispose();
  const afterDispose = new RequestStallGuard(0, external.signal);
  assert.equal(afterDispose.signal.aborted, true);

  const never = new AbortController();
  const disposed = new RequestStallGuard(0, never.signal);
  disposed.dispose();
  never.abort();
  assert.equal(disposed.signal.aborted, false);

  const timerGuard = new RequestStallGuard(1000);
  timerGuard.dispose();
  timerGuard.touch();
});

test('RequestStallGuard：先取消就保留原错误，已出队或已被进度替换的计时回调无效', () => {
  const callbacks: Array<() => void> = [];
  const timers = {
    setTimeout: (callback: () => void, ms: number) => {
      callbacks.push(callback);
      return setTimeout(callback, ms);
    },
    clearTimeout,
  };
  const caller = new AbortController();
  const guard = new RequestStallGuard(1_000, caller.signal, timers);
  guard.touch();
  callbacks[0]!();
  assert.equal(guard.signal.aborted, false);
  const cancel = new Error('caller cancelled');
  caller.abort(cancel);
  callbacks[1]!();
  assert.equal(guard.signal.reason, cancel);
  assert.equal(guard.timedOut, false);
  assert.equal(new ModelRequestGuard(1_000).wrap(cancel, guard, '请求'), cancel);
  const cancelled = new RequestStallGuard(1_000, caller.signal, timers);
  assert.equal(cancelled.signal.reason, cancel);
  assert.equal(callbacks.length, 2);
  const late = new AbortController();
  const timed = new RequestStallGuard(1_000, late.signal, timers);
  callbacks[2]!();
  late.abort(cancel);
  assert.equal(timed.timedOut, true);
  assert.notEqual(timed.signal.reason, cancel);
  timed.dispose();
});

test('RequestStallGuard：释放后已出队的计时回调无效，迟到的进度也不能重启计时', () => {
  const callbacks: Array<() => void> = [];
  const cleared: NodeJS.Timeout[] = [];
  const guard = new RequestStallGuard(1_000, undefined, {
    setTimeout: (callback, ms) => {
      callbacks.push(callback);
      return setTimeout(callback, ms);
    },
    clearTimeout: (timer) => {
      cleared.push(timer);
      clearTimeout(timer);
    },
  });
  guard.dispose();
  guard.touch();
  guard.dispose();
  assert.equal(cleared.length, 1);
  assert.equal(callbacks.length, 1);
  callbacks[0]!();
  assert.equal(guard.timedOut, false);
  assert.equal(guard.signal.aborted, false);
});

// ------------------------------- MockModel -------------------------------

test('MockModel：首次工具脚本/后续文本/结构化输出/尾部 system', async () => {
  const model = new MockModel();
  assert.equal(model.name, 'mock');
  const first = await model.generate(requestOf());
  assert.equal(first.toolCalls?.[0]?.name, 'shell');
  const second = await model.generate(requestOf());
  assert.match(second.text ?? '', /任务完成/u);

  const tailSystem = await new MockModel().generate(
    requestOf([
      { role: 'user', content: 'hi' },
      { role: 'system', content: 'tail' },
    ]),
  );
  assert.equal(tailSystem.toolCalls?.length, 1);

  const systemOnly = await new MockModel().generate(
    requestOf([{ role: 'system', content: 'only' }]),
  );
  assert.match(systemOnly.text ?? '', /任务完成/u);

  const jsonObject = await new MockModel().generate({
    ...requestOf([{ role: 'user', content: 'hi' }]),
    responseFormat: { kind: 'json-object' },
  });
  assert.deepEqual(JSON.parse(jsonObject.text ?? '{}'), { mock: true });

  const schema = await new MockModel().generate({
    ...requestOf([{ role: 'user', content: 'hi' }]),
    responseFormat: {
      kind: 'json-schema',
      name: 'out',
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          count: { type: 'number' },
          integer: { type: 'integer' },
          flag: { type: 'boolean' },
          list: { type: 'array' },
          nested: { type: 'object' },
          unknown: { type: 'null' },
          missing: {},
        },
        required: ['name', 'count'],
      },
    },
  });
  assert.deepEqual(JSON.parse(schema.text ?? '{}'), { name: 'mock', count: 0 });

  const allProps = await new MockModel().generate({
    ...requestOf([{ role: 'user', content: 'hi' }]),
    responseFormat: {
      kind: 'json-schema',
      name: 'out',
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          count: { type: 'number' },
          integer: { type: 'integer' },
          flag: { type: 'boolean' },
          list: { type: 'array' },
          nested: { type: 'object' },
          unknown: { type: 'null' },
          missing: {},
        },
      },
    },
  });
  assert.deepEqual(JSON.parse(allProps.text ?? '{}'), {
    name: 'mock',
    count: 0,
    integer: 0,
    flag: false,
    list: [],
    nested: {},
    unknown: null,
    missing: null,
  });

  const noProperties = await new MockModel().generate({
    ...requestOf([{ role: 'user', content: 'hi' }]),
    responseFormat: { kind: 'json-schema', name: 'out', schema: { type: 'object', properties: null } },
  });
  assert.deepEqual(JSON.parse(noProperties.text ?? '{}'), {});

  const scalarProperties = await new MockModel().generate({
    ...requestOf([{ role: 'user', content: 'hi' }]),
    responseFormat: {
      kind: 'json-schema',
      name: 'out',
      schema: {
        type: 'object',
        properties: { scalar: 'not-a-schema', nullSpec: null },
      },
    },
  });
  assert.deepEqual(JSON.parse(scalarProperties.text ?? '{}'), { scalar: null, nullSpec: null });
});

// ------------------------------- ResponsesStreamAccumulator -------------------------------

test('ResponsesStreamAccumulator：事件分派/工具增量/终态/畸形帧', () => {
  const { callbacks, texts, tools } = callbacksOf();
  const accumulator = new ResponsesStreamAccumulator(callbacks);
  accumulator.handle({ event: 'message', data: '[DONE]' });
  accumulator.handle({ event: 'message', data: JSON.stringify({ type: 'response.output_text.delta', delta: 'he' }) });
  accumulator.handle({ event: 'message', data: JSON.stringify({ type: 'response.output_text.delta', delta: '' }) });
  accumulator.handle({ event: 'message', data: JSON.stringify({ type: 'response.output_text.delta', delta: 42 }) });
  accumulator.handle({
    event: 'message',
    data: JSON.stringify({ type: 'response.output_item.added', item: { type: 'message' } }),
  });
  accumulator.handle({ event: 'message', data: JSON.stringify({ type: 'response.output_item.added' }) });
  accumulator.handle({
    event: 'message',
    data: JSON.stringify({
      type: 'response.output_item.added',
      item: { type: 'function_call', id: 'item_1', call_id: 'call_1', name: 'read', arguments: '{"a":' },
    }),
  });
  accumulator.handle({
    event: 'message',
    data: JSON.stringify({ type: 'response.function_call_arguments.delta', item_id: 'item_1', delta: '1}' }),
  });
  accumulator.handle({
    event: 'message',
    data: JSON.stringify({ type: 'response.function_call_arguments.delta', delta: '"orphan":' }),
  });
  accumulator.handle({
    event: 'message',
    data: JSON.stringify({ type: 'response.function_call_arguments.delta', delta: '' }),
  });
  accumulator.handle({
    event: 'response.completed',
    data: JSON.stringify({ response: { id: 'r1', status: 'completed', output: [] } }),
  });
  accumulator.handle({ event: 'message', data: JSON.stringify({ type: 'response.completed' }) });
  accumulator.handle({
    event: 'message',
    data: JSON.stringify({ type: 'response.incomplete', response: { id: 'r2', status: 'incomplete', output: [] } }),
  });
  accumulator.handle({ event: 'message', data: JSON.stringify({ type: 'something.else' }) });

  assert.deepEqual(texts, ['he']);
  assert.equal(accumulator.textOf(), 'he');
  // EX-01 迟到分片（2027-01-02 行为变更）：第一个终态为准，之后的 completed / incomplete 不得改写结果。
  assert.equal(accumulator.completedOf()?.['id'], 'r1');
  assert.equal(tools.length, 3);
  assert.equal((tools[0] as { id: string }).id, 'call_1');
  assert.equal((tools[1] as { partialJson: string }).partialJson, '{"a":1}');

  const errorAccumulator = new ResponsesStreamAccumulator(callbacksOf().callbacks);
  assert.throws(
    () =>
      errorAccumulator.handle({
        event: 'message',
        data: JSON.stringify({ type: 'error', error: { code: 'server_error', message: 'boom' } }),
      }),
    (error: unknown) => error instanceof ModelCallError && error.status === 500,
  );
  assert.throws(
    () =>
      errorAccumulator.handle({
        event: 'response.failed',
        data: JSON.stringify({ response: { error: { type: 'overloaded_error', message: 'busy' } } }),
      }),
    (error: unknown) => error instanceof ModelCallError && error.status === 529,
  );
  assert.throws(
    () => errorAccumulator.handle({ event: 'message', data: 'not-json' }),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );
  assert.throws(
    () => errorAccumulator.handle({ event: 'message', data: '[]' }),
    (error: unknown) => error instanceof ModelCallError && error.retryable === false,
  );

  const withoutToolCallback = new ResponsesStreamAccumulator({ onText: () => undefined });
  withoutToolCallback.handle({
    event: 'message',
    data: JSON.stringify({
      type: 'response.output_item.added',
      item: { type: 'function_call', id: 'item_2', call_id: 'call_2', name: 'read' },
    }),
  });
  withoutToolCallback.handle({
    event: 'message',
    data: JSON.stringify({ type: 'response.function_call_arguments.delta', item_id: 'item_2', delta: '{}' }),
  });
  assert.equal(withoutToolCallback.textOf(), '');
});
