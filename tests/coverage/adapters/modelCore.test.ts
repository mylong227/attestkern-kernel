/**
 * 域 A / model 适配器补测（二）：路由、能力探针、请求守卫与线体映射纯逻辑。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type {
  ModelMessage,
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelToolCallRef,
  StreamCallbacks,
} from '../../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../../src/contracts/ports/model/model.ts';
import type { ModelRouterOptions } from '../../../src/contracts/ports/model/modelRouterOptions.ts';
import type { RouterEntry } from '../../../src/contracts/ports/model/routerEntry.ts';
import { AnthropicThinking } from '../../../src/kernel/adapters/model/anthropicThinking.ts';
import { MockModel } from '../../../src/kernel/adapters/model/mockModel.ts';
import { ModelCapabilityProbe } from '../../../src/kernel/adapters/model/modelCapabilityProbe.ts';
import { ModelHttpErrors } from '../../../src/kernel/adapters/model/modelHttpErrors.ts';
import { ModelReasoningEfforts } from '../../../src/kernel/adapters/model/modelReasoningEfforts.ts';
import { ModelRequestGuard } from '../../../src/kernel/adapters/model/modelRequestGuard.ts';
import { ModelResponseFormats } from '../../../src/kernel/adapters/model/modelResponseFormats.ts';
import { ModelRouter } from '../../../src/kernel/adapters/model/modelRouter.ts';
import { RequestStallGuard } from '../../../src/kernel/adapters/model/requestStallGuard.ts';
import { ResponsesInput } from '../../../src/kernel/adapters/model/responsesInput.ts';
import { RoutePricing } from '../../../src/kernel/adapters/model/routePricing.ts';
import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';

const userMessage = (content: string): ModelMessage => ({ role: 'user', content });

const requestOf = (messages: readonly ModelMessage[] = [userMessage('hi')]): ModelRequest => ({
  messages,
  tools: [],
});

const outputOf = (text: string): ModelOutput => ({ text });

interface AdapterScript {
  readonly output?: ModelOutput;
  readonly error?: unknown;
  readonly streamOutput?: ModelOutput;
  readonly streamError?: unknown;
  readonly onGenerate?: () => void;
  readonly onStream?: () => void;
}

const adapterOf = (script: AdapterScript = {}): ModelPort => {
  const generate = async (): Promise<ModelOutput> => {
    script.onGenerate?.();
    if (script.error !== undefined) throw script.error;
    return script.output ?? outputOf('ok');
  };
  const base = { name: 'inner', generate };
  if (script.streamOutput === undefined && script.streamError === undefined && script.onStream === undefined) {
    return base;
  }
  return {
    ...base,
    stream: async (_request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> => {
      script.onStream?.();
      if (script.streamError !== undefined) throw script.streamError;
      callbacks.onText('streamed');
      return script.streamOutput ?? outputOf('streamed');
    },
  };
};

const entryOf = (
  model: string,
  script: AdapterScript = {},
  extra: Omit<RouterEntry, 'adapter' | 'model'> = {},
): RouterEntry => ({ adapter: adapterOf(script), model, ...extra });

const routerOf = (options: ModelRouterOptions): ModelRouter => new ModelRouter(options);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// -------------------------------- ModelRouter --------------------------------

test('ModelRouter：空 entries fail-closed；round-robin 轮询与 routeReason 默认空', async () => {
  assert.throws(() => routerOf({ entries: [], strategy: 'round-robin' }), /至少一个 entry/u);
  const router = routerOf({
    strategy: 'round-robin',
    entries: [entryOf('a', { output: outputOf('A') }), entryOf('b', { output: outputOf('B') })],
  });
  assert.equal(router.name, 'model-router');
  assert.equal(router.routeReason, '');
  assert.equal((await router.generate(requestOf())).text, 'A');
  assert.equal((await router.generate(requestOf())).text, 'B');
  assert.equal((await router.generate(requestOf())).text, 'A');
});

test('ModelRouter：least-cost 按累计成本选择并在无定价时回退轮询', async () => {
  const priced = routerOf({
    strategy: 'least-cost',
    entries: [
      entryOf('a', { output: outputOf('A') }, { pricing: { inputPer1M: 10, outputPer1M: 20 } }),
      entryOf('b', {}, { pricing: { inputPer1M: 1, outputPer1M: 2 } }),
    ],
  });
  assert.equal((await priced.generate(requestOf())).text, 'A');
  priced.recordUsage('a', 1_000_000, 1_000_000);
  priced.recordUsage('missing', 1_000_000, 1_000_000);
  assert.equal((await priced.generate(requestOf())).text, 'ok');
  assert.equal((await priced.generate(requestOf())).text, 'ok');

  const unpriced = routerOf({
    strategy: 'least-cost',
    entries: [entryOf('a', { output: outputOf('A') }), entryOf('b', { output: outputOf('B') })],
  });
  assert.equal((await unpriced.generate(requestOf())).text, 'A');
  assert.equal((await unpriced.generate(requestOf())).text, 'B');
});

test('ModelRouter：by-task 关键词 / 单 entry 推理报错 / taskField 限定', async () => {
  const router = routerOf({
    strategy: 'by-task',
    entries: [entryOf('code', { output: outputOf('CODE') }), entryOf('reason', { output: outputOf('REASON') })],
  });
  assert.equal((await router.generate(requestOf([userMessage('请实现一个函数')]))).text, 'CODE');
  assert.equal((await router.generate(requestOf([userMessage('分析一下为什么')]))).text, 'REASON');
  assert.equal((await router.generate(requestOf([userMessage('hello')]))).text, 'CODE');
  assert.equal((await router.generate(requestOf([userMessage('hello')]))).text, 'REASON');

  const single = routerOf({ strategy: 'by-task', entries: [entryOf('only')] });
  await assert.rejects(single.generate(requestOf([userMessage('推理')])), /只配置了 1 个 entry/u);

  const fieldLimited = routerOf({
    strategy: 'by-task',
    taskField: 'user',
    entries: [entryOf('a', { output: outputOf('A') }), entryOf('b', { output: outputOf('B') })],
  });
  assert.equal(
    (
      await fieldLimited.generate(
        requestOf([
          { role: 'system', content: '代码' },
          userMessage('plain'),
        ]),
      )
    ).text,
    'A',
  );
});

test('ModelRouter：by-context 排除装不下的窗口并取最小窗口；by-role 映射与 fail-closed', async () => {
  const contextRouter = routerOf({
    strategy: 'by-context',
    entries: [
      entryOf('big', { output: outputOf('BIG') }, { maxContextTokens: 100_000 }),
      entryOf('small', { output: outputOf('SMALL') }, { maxContextTokens: 50 }),
      entryOf('unlimited', { output: outputOf('UNLIMITED') }),
    ],
  });
  const long = await contextRouter.generate(requestOf([userMessage('hi')]));
  assert.equal(long.text, 'SMALL');
  assert.match(contextRouter.routeReason, /by-context estimated=/u);

  const tooBig = routerOf({
    strategy: 'by-context',
    entries: [
      entryOf('a', { output: outputOf('A') }, { maxContextTokens: 1 }),
      entryOf('b', { output: outputOf('B') }, { maxContextTokens: 2 }),
    ],
  });
  // R30：所有窗口均不足时禁止把请求发送给第一个不合格的模型。
  await assert.rejects(tooBig.generate(requestOf([userMessage('x'.repeat(100))])), /无可用模型候选.*context/u);

  const roleRouter = routerOf({
    strategy: 'by-role',
    entries: [entryOf('a', { output: outputOf('A') }), entryOf('b', { output: outputOf('B') })],
    roles: { executor: 'b' },
  });
  assert.equal((await roleRouter.generate(requestOf())).text, 'A');
  assert.match(roleRouter.routeReason, /fallback=a/u);
  assert.equal((await roleRouter.generate({ ...requestOf(), role: 'executor' })).text, 'B');
  assert.match(roleRouter.routeReason, /chosen=b/u);
  assert.equal((await roleRouter.generate({ ...requestOf(), role: 'unknown' as never })).text, 'A');

  const badRole = routerOf({
    strategy: 'by-role',
    entries: [entryOf('a')],
    roles: { executor: 'ghost' },
  });
  await assert.rejects(
    badRole.generate({ ...requestOf(), role: 'executor' }),
    /映射到未知模型/u,
  );
});

test('ModelRouter：ucb1 冷启动 + 理由 / 奖励记录', async () => {
  const router = routerOf({
    strategy: 'ucb1',
    entries: [entryOf('a', { output: outputOf('A') }), entryOf('b', { output: outputOf('B') })],
  });
  assert.equal((await router.generate(requestOf())).text, 'A');
  assert.match(router.routeReason, /ucb1 chosen=a pulls=0 mean=0.000/u);
  assert.equal((await router.generate(requestOf())).text, 'B');
  assert.match(router.routeReason, /ucb1 chosen=b/u);

  const failing = routerOf({
    strategy: 'ucb1',
    entries: [entryOf('bad', { error: new Error('nope') }), entryOf('good')],
  });
  await assert.rejects(failing.generate(requestOf()), /nope/u);
  assert.equal((await failing.generate(requestOf())).text, 'ok');
});

test('ModelRouter：health-fallback 降级 / 非重试即停 / 取消 / 全失败', async () => {
  const retryable = new ModelCallError('temporary', { status: 503, retryable: true });
  const fallback = routerOf({
    strategy: 'health-fallback',
    entries: [entryOf('bad', { error: retryable }), entryOf('good', { output: outputOf('OK') })],
  });
  assert.equal((await fallback.generate(requestOf())).text, 'OK');

  let secondCalls = 0;
  const nonRetryable = new ModelCallError('bad request', { status: 400, retryable: false });
  const strict = routerOf({
    strategy: 'health-fallback',
    entries: [
      entryOf('bad', { error: nonRetryable }),
      entryOf('good', {
        output: outputOf('OK'),
        onGenerate: () => {
          secondCalls += 1;
        },
      }),
    ],
  });
  await assert.rejects(strict.generate(requestOf()), /bad request/u);
  assert.equal(secondCalls, 0);

  const statusOnly = Object.assign(new Error('plain-400'), { status: 400 });
  await assert.rejects(
    routerOf({ strategy: 'health-fallback', entries: [entryOf('a', { error: statusOnly })] }).generate(
      requestOf(),
    ),
    /plain-400/u,
  );

  const controller = new AbortController();
  controller.abort();
  const cancelled = routerOf({
    strategy: 'health-fallback',
    entries: [entryOf('a', { output: outputOf('A') })],
  });
  await assert.rejects(
    cancelled.generate({ ...requestOf(), signal: controller.signal }),
    { name: 'CancelledError', attempts: 0, usage: undefined },
  );

  const allFail = routerOf({
    strategy: 'health-fallback',
    entries: [entryOf('a', { error: new Error('first') }), entryOf('b', { error: new Error('second') })],
  });
  await assert.rejects(allFail.generate(requestOf()), /second/u);

  const nonError = routerOf({
    strategy: 'health-fallback',
    entries: [entryOf('a', { error: 'string-error' })],
  });
  await assert.rejects(nonError.generate(requestOf()), /所有 entry 均失败/u);
});

test('ModelRouter：stream 转发 / 不支持即 fail-closed / 失败记录并抛出', async () => {
  const supported = routerOf({
    strategy: 'round-robin',
    entries: [
      entryOf('a', { streamOutput: { text: 'S' }, streamError: undefined }),
    ],
  });
  const seen: string[] = [];
  const out = await supported.stream(requestOf(), {
    onText: (text) => seen.push(text),
  });
  assert.equal(out.text, 'S');
  assert.deepEqual(seen, ['streamed']);

  const unsupported = routerOf({
    strategy: 'round-robin',
    entries: [entryOf('a')],
  });
  assert.throws(
    () => unsupported.stream(requestOf(), { onText: () => undefined }),
    /不支持 stream/u,
  );

  const failing = routerOf({
    strategy: 'round-robin',
    entries: [entryOf('a', { streamError: new ModelCallError('stream-fail', { retryable: true }) })],
  });
  await assert.rejects(
    failing.stream(requestOf(), { onText: () => undefined }),
    /stream-fail/u,
  );
});

// ------------------------------ ModelCapabilityProbe ------------------------------

const probeModelOf = (
  outputs: readonly ModelOutput[],
  options: {
    readonly throws?: unknown;
    readonly streamText?: string;
    readonly streamThrows?: unknown;
    readonly withStream?: boolean;
  } = {},
): { readonly model: ModelPort; readonly requests: ModelRequest[] } => {
  const queue = [...outputs];
  const requests: ModelRequest[] = [];
  const base: ModelPort = {
    name: 'probe-model',
    generate: async (request) => {
      requests.push(request);
      if (options.throws !== undefined) throw options.throws;
      return queue.shift() ?? outputOf('');
    },
  };
  if (options.withStream === false) return { model: base, requests };
  return {
    requests,
    model: {
      ...base,
      stream: async (_request, callbacks) => {
        if (options.streamThrows !== undefined) throw options.streamThrows;
        if (options.streamText !== undefined && options.streamText !== '') {
          callbacks.onText(options.streamText);
        }
        return outputOf(options.streamText ?? '');
      },
    },
  };
};

const toolCall = (name: string): ModelToolCallRef => ({ id: `id-${name}`, name, arguments: {} });

test('ModelCapabilityProbe：全项通过的能力卡与渲染（JSON / 表格）', async () => {
  const { model } = probeModelOf(
    [
      outputOf('basic-ok'),
      { toolCalls: [toolCall('get_weather')] },
      { toolCalls: [toolCall('get_time'), toolCall('get_date')] },
      outputOf('```json\n{"a":1}\n```'),
      outputOf('reasoned'),
    ],
    { streamText: 'streamed' },
  );
  const card = await ModelCapabilityProbe.run(model);
  assert.equal(card.model, 'probe-model');
  assert.equal(card.ok, true);
  assert.equal(card.probes.length, 6);
  assert.deepEqual(
    card.probes.map((probe) => probe.status),
    ['pass', 'pass', 'pass', 'pass', 'pass', 'pass'],
  );
  const json = ModelCapabilityProbe.render(card, true);
  assert.equal((JSON.parse(json) as { ok: boolean }).ok, true);
  const text = ModelCapabilityProbe.render(card, false);
  assert.match(text, /probe-model/u);
  assert.match(text, /\n$/u);
});

test('ModelCapabilityProbe：行为不符 / 请求异常 / 无流式面分别标 fail / error / unsupported', async () => {
  const failing = probeModelOf(
    [outputOf(''), outputOf('text only'), { toolCalls: [toolCall('get_time')] }, outputOf('not-json'), outputOf('')],
    { streamText: '' },
  );
  const failedCard = await ModelCapabilityProbe.run(failing.model);
  assert.equal(failedCard.ok, false);
  assert.deepEqual(
    failedCard.probes.map((probe) => probe.status),
    ['fail', 'fail', 'fail', 'fail', 'fail', 'fail'],
  );

  const erroring = probeModelOf([], { throws: new Error('boom\n  spaced'), streamThrows: new Error('stream-boom') });
  const errorCard = await ModelCapabilityProbe.run(erroring.model);
  assert.equal(errorCard.probes.every((probe) => probe.status === 'error'), true);
  assert.match(errorCard.probes[0]?.detail ?? '', /boom spaced/u);

  const unsupported = probeModelOf([outputOf('ok')], { withStream: false });
  const unsupportedCard = await ModelCapabilityProbe.run(unsupported.model);
  assert.equal(unsupportedCard.probes[5]?.status, 'unsupported');
  assert.equal(unsupportedCard.ok, false);

  const streamError = probeModelOf(
    [outputOf('ok'), { toolCalls: [toolCall('get_weather')] }, { toolCalls: [toolCall('get_time'), toolCall('get_date')] }, outputOf('{}'), outputOf('ok')],
    { streamThrows: new Error('stream-boom') },
  );
  const streamErrorCard = await ModelCapabilityProbe.run(streamError.model);
  assert.equal(streamErrorCard.probes[5]?.status, 'error');
});

test('ModelCapabilityProbe.render：fail / error / unsupported 标记与失败结论', () => {
  const text = ModelCapabilityProbe.render(
    {
      model: 'm',
      ok: false,
      probes: [
        { id: 'a', title: 'A', status: 'pass', detail: 'ok' },
        { id: 'b', title: 'B', status: 'fail', detail: 'nope' },
        { id: 'c', title: 'C', status: 'error', detail: 'boom' },
        { id: 'd', title: 'D', status: 'unsupported', detail: 'none' },
      ],
    },
    false,
  );
  assert.match(text, /A/u);
  assert.match(text, /nope/u);
  assert.match(text, /boom/u);
  assert.match(text, /none/u);
});

// ------------------------------ ModelResponseFormats ------------------------------

test('ModelResponseFormats：四通路映射与 OpenAI 名称约束', () => {
  assert.equal(ModelResponseFormats.toOpenAiChat(undefined), undefined);
  assert.equal(ModelResponseFormats.toOpenAiChat({ kind: 'text' }), undefined);
  assert.deepEqual(ModelResponseFormats.toOpenAiChat({ kind: 'json-object' }), {
    type: 'json_object',
  });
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
  assert.throws(
    () => ModelResponseFormats.toOpenAiChat({ kind: 'json-schema', name: 'bad name', schema: {} }),
    /name 不合规/u,
  );

  assert.equal(ModelResponseFormats.toResponsesText(undefined), undefined);
  assert.deepEqual(ModelResponseFormats.toResponsesText({ kind: 'json-object' }), {
    format: { type: 'json_object' },
  });
  assert.deepEqual(
    ModelResponseFormats.toResponsesText({ kind: 'json-schema', name: 'out', schema: { type: 'object' } }),
    { format: { type: 'json_schema', name: 'out', schema: { type: 'object' } } },
  );

  assert.equal(ModelResponseFormats.toAnthropicForcedTool(undefined), undefined);
  const forcedObject = ModelResponseFormats.toAnthropicForcedTool({ kind: 'json-object' });
  assert.equal(forcedObject?.tool['name'], 'structured_output');
  assert.deepEqual(forcedObject?.toolChoice, { type: 'tool', name: 'structured_output' });
  const forcedSchema = ModelResponseFormats.toAnthropicForcedTool({
    kind: 'json-schema',
    name: 'out',
    schema: { type: 'object' },
  });
  assert.deepEqual(forcedSchema?.tool['input_schema'], { type: 'object' });

  assert.equal(ModelResponseFormats.toOllamaFormat(undefined), undefined);
  assert.equal(ModelResponseFormats.toOllamaFormat({ kind: 'json-object' }), 'json');
  assert.deepEqual(ModelResponseFormats.toOllamaFormat({ kind: 'json-schema', name: 'x', schema: { type: 'string' } }), {
    type: 'string',
  });
});

// ------------------------------ ModelHttpErrors ------------------------------

test('ModelHttpErrors：可重试判定 / Retry-After 解析 / 响应结构化失败', async () => {
  assert.equal(ModelHttpErrors.retryableOf(429), true);
  assert.equal(ModelHttpErrors.retryableOf(408), true);
  assert.equal(ModelHttpErrors.retryableOf(409), true);
  assert.equal(ModelHttpErrors.retryableOf(503), true);
  assert.equal(ModelHttpErrors.retryableOf(400), false);
  assert.equal(ModelHttpErrors.retryableOf(600), false);

  assert.equal(ModelHttpErrors.parseRetryAfter('2'), 2_000);
  assert.equal(ModelHttpErrors.parseRetryAfter('999999'), ModelHttpErrors.MAX_RETRY_AFTER_MS);
  assert.equal(ModelHttpErrors.parseRetryAfter('-1'), 0);
  assert.equal(ModelHttpErrors.parseRetryAfter('garbage'), undefined);
  const future = new Date(Date.now() + 60_000).toUTCString();
  assert.equal(typeof ModelHttpErrors.parseRetryAfter(future), 'number');
  const past = new Date(Date.now() - 60_000).toUTCString();
  assert.equal(ModelHttpErrors.parseRetryAfter(past), 0);

  const response = new Response('server busy', {
    status: 503,
    headers: { 'retry-after': '1' },
  });
  const error = await ModelHttpErrors.from(response, 'label');
  assert.equal(error.status, 503);
  assert.equal(error.retryable, true);
  assert.equal(error.retryAfterMs, 1_000);
  assert.match(error.responseBody ?? '', /server busy/u);

  const badRequest = await ModelHttpErrors.from(
    new Response('bad', { status: 400 }),
    'label',
    requestOf([
      { role: 'assistant', content: 'thinking', reasoningContent: 'why', toolCalls: [toolCall('x')] },
      { role: 'tool', toolCallId: 'id-x', content: 'res' },
      { role: 'user', content: 'hello' },
    ]),
  );
  assert.equal(badRequest.retryable, false);
  const dump = ModelHttpErrors.requestDump(
    requestOf([{ role: 'assistant', content: 'x'.repeat(200), reasoningContent: 'r' }]),
  );
  assert.equal(dump[0]?.['hasReasoning'], 'len=1');
  assert.equal((dump[0]?.['hasContent'] as string).length, 80);
  assert.equal(dump[0]?.['toolCalls'], 0);
});

test('ModelHttpErrors.streamError：伪状态码映射', () => {
  const cases: { readonly type: string; readonly message: string; readonly status: number }[] = [
    { type: 'invalid_request_error', message: '', status: 400 },
    { type: 'authentication_error', message: 'unauthorized', status: 401 },
    { type: 'permission_error', message: 'forbidden', status: 403 },
    { type: 'quota_error', message: 'insufficient_quota', status: 402 },
    { type: 'overloaded_error', message: '', status: 529 },
    { type: 'rate_limit_error', message: '', status: 429 },
    { type: 'timeout_error', message: '', status: 504 },
    { type: 'unknown_error', message: 'x', status: 500 },
  ];
  for (const item of cases) {
    const error = ModelHttpErrors.streamError('Provider', item.type, item.message);
    assert.equal(error.status, item.status);
  }
  assert.match(ModelHttpErrors.streamError('P', 'unknown_error', '').message, /P 流中错误: unknown_error$/u);
});

// ------------------------------ 请求守卫 ------------------------------

test('RequestStallGuard：空闲超时 / touch 续期 / dispose 与外部信号', async () => {
  const guard = new RequestStallGuard(5);
  assert.equal(guard.timedOut, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(guard.timedOut, true);
  assert.equal(guard.signal.aborted, true);
  guard.dispose();

  const touched = new RequestStallGuard(30);
  touched.touch();
  touched.touch();
  touched.dispose();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(touched.signal.aborted, false);

  const disabled = new RequestStallGuard(0);
  disabled.touch();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(disabled.signal.aborted, false);
  disabled.dispose();

  const controller = new AbortController();
  const forwarded = new RequestStallGuard(1_000, controller.signal);
  controller.abort();
  assert.equal(forwarded.signal.aborted, true);
  assert.equal(forwarded.timedOut, false);
  forwarded.dispose();

  const preset = new AbortController();
  preset.abort();
  const presetGuard = new RequestStallGuard(1_000, preset.signal);
  assert.equal(presetGuard.signal.aborted, true);
  presetGuard.dispose();
  presetGuard.dispose();
});

test('ModelRequestGuard：阈值解析 / open 语义 / 超时归类', async () => {
  assert.equal(ModelRequestGuard.resolveTimeoutMs(123), 123);
  await KernelEnv.withSnapshot({ ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS: '456' }, () => {
    assert.equal(ModelRequestGuard.resolveTimeoutMs(), 456);
  });
  await KernelEnv.withSnapshot({ ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS: 'not-a-number' }, () => {
    assert.equal(ModelRequestGuard.resolveTimeoutMs(), 300_000);
  });
  await KernelEnv.withSnapshot({ ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS: '   ' }, () => {
    assert.equal(ModelRequestGuard.resolveTimeoutMs(), 300_000);
  });

  const disabled = new ModelRequestGuard(0);
  assert.equal(disabled.open(requestOf()), undefined);
  const controller = new AbortController();
  assert.equal(disabled.open({ ...requestOf(), signal: controller.signal }) !== undefined, true);
  const guard = new ModelRequestGuard(5).open(requestOf());
  assert.ok(guard !== undefined);

  const latency = new ModelRequestGuard(5);
  const guardForWrap = new RequestStallGuard(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const wrapped = latency.wrap(new Error('net'), guardForWrap, '标签');
  assert.ok(wrapped instanceof ModelCallError);
  assert.equal(wrapped.retryable, true);
  assert.match(wrapped.message, /标签超时/u);

  const plain = new Error('plain');
  assert.equal(latency.wrap(plain, undefined, 'L'), plain);
  const freshGuard = new RequestStallGuard(1_000);
  assert.equal(latency.wrap(plain, freshGuard, 'L'), plain);
  const structured = new ModelCallError('structured', { retryable: true });
  assert.equal(latency.wrap(structured, freshGuard, 'L'), structured);
  guardForWrap.dispose();
  freshGuard.dispose();
});

// ------------------------------ 纯映射类 ------------------------------

test('MockModel：结构化输出优先 / 首次工具脚本 / 后续最终文本', async () => {
  const model = new MockModel();
  assert.equal(model.name, 'mock');
  const schemaOutput = await model.generate({
    ...requestOf(),
    responseFormat: {
      kind: 'json-schema',
      name: 'x',
      schema: {
        type: 'object',
        required: ['name', 'count'],
        properties: {
          name: { type: 'string' },
          count: { type: 'integer' },
          ok: { type: 'boolean' },
          list: { type: 'array' },
          obj: { type: 'object' },
          weird: { type: 'mystery' },
        },
      },
    },
  });
  assert.deepEqual(JSON.parse(schemaOutput.text ?? '{}'), {
    name: 'mock',
    count: 0,
  });

  const objectOutput = await model.generate({
    ...requestOf(),
    responseFormat: { kind: 'json-object' },
  });
  assert.deepEqual(JSON.parse(objectOutput.text ?? '{}'), { mock: true });

  const textOutput = await model.generate({
    ...requestOf(),
    responseFormat: { kind: 'text' },
  });
  assert.match(textOutput.text ?? '', /模拟模型适配器输出/u);

  const model2 = new MockModel();
  const tool = await model2.generate(
    requestOf([userMessage('hi'), { role: 'system', content: 'tail' }]),
  );
  assert.equal(tool.toolCalls?.[0]?.name, 'shell');
  const after = await model2.generate(requestOf([userMessage('again')]));
  assert.equal(after.toolCalls, undefined);

  const noUser = new MockModel();
  const noUserOut = await noUser.generate(
    requestOf([{ role: 'assistant', content: 'a' }]),
  );
  assert.equal(noUserOut.toolCalls, undefined);
});

test('ModelReasoningEfforts：四通路映射与 Anthropic 预算边界', () => {
  assert.equal(ModelReasoningEfforts.toOpenAiChat(undefined), undefined);
  assert.equal(ModelReasoningEfforts.toOpenAiChat(''), undefined);
  assert.deepEqual(ModelReasoningEfforts.toOpenAiChat('high'), { reasoning_effort: 'high' });
  assert.deepEqual(ModelReasoningEfforts.toResponses('low'), { reasoning: { effort: 'low' } });
  assert.equal(ModelReasoningEfforts.toResponses(undefined), undefined);
  assert.deepEqual(ModelReasoningEfforts.toAnthropic('medium'), {
    thinking: { type: 'enabled', budget_tokens: 8192 },
  });
  assert.equal(ModelReasoningEfforts.toAnthropic('none'), undefined);
  assert.equal(ModelReasoningEfforts.toAnthropic(undefined), undefined);
  assert.throws(() => ModelReasoningEfforts.toAnthropic('turbo'), /无法把 reasoningEffort/u);
  assert.equal(ModelReasoningEfforts.anthropicMaxTokens('none', 512), 512);
  assert.equal(ModelReasoningEfforts.anthropicMaxTokens(undefined), 4096);
  assert.equal(ModelReasoningEfforts.anthropicMaxTokens('max', 4096), 33_792);
  assert.deepEqual(ModelReasoningEfforts.toOllama('none'), { think: false });
  assert.deepEqual(ModelReasoningEfforts.toOllama('minimal'), { think: false });
  assert.deepEqual(ModelReasoningEfforts.toOllama('high'), { think: true });
  assert.equal(ModelReasoningEfforts.toOllama(undefined), undefined);
  assert.deepEqual(
    ModelReasoningEfforts.ANTHROPIC_BUDGET_ORDER,
    Object.values(ModelReasoningEfforts.ANTHROPIC_BUDGETS),
  );
});

test('AnthropicThinking：解析 thinking 块 / 回传 wire 块', () => {
  assert.deepEqual(AnthropicThinking.parse([]), {});
  assert.deepEqual(
    AnthropicThinking.parse([
      { type: 'text' },
      { type: 'thinking', thinking: 'a', signature: 's1' },
      { type: 'thinking', thinking: 'b', signature: 's2' },
    ]),
    { thinking: 'ab', signature: 's2' },
  );
  assert.deepEqual(AnthropicThinking.wireBlocks({ role: 'user', content: 'x' }), undefined);
  assert.deepEqual(
    AnthropicThinking.wireBlocks({ role: 'assistant', content: 'x', thinking: { signature: 's' } }),
    [{ type: 'text', text: 'x' }],
  );
  assert.deepEqual(
    AnthropicThinking.wireBlocks({
      role: 'assistant',
      content: 'answer',
      thinking: { text: 'why', signature: 'sig' },
    }),
    [
      { type: 'thinking', thinking: 'why', signature: 'sig' },
      { type: 'text', text: 'answer' },
    ],
  );
  assert.equal(
    AnthropicThinking.wireBlocks({ role: 'assistant', content: '', thinking: { signature: 'sig' } }),
    undefined,
  );
  assert.deepEqual(
    AnthropicThinking.wireBlocks({ role: 'assistant', content: 'a', reasoningContent: 'r', reasoningSignature: 's' }),
    [
      { type: 'thinking', thinking: 'r', signature: 's' },
      { type: 'text', text: 'a' },
    ],
  );
});

test('ResponsesInput：tool / assistant 工具轮 / 普通消息的项序列化', () => {
  assert.deepEqual(ResponsesInput.itemsOf({ role: 'tool', content: 'r' }), [
    { role: 'user', content: 'r' },
  ]);
  assert.deepEqual(
    ResponsesInput.itemsOf({ role: 'tool', toolCallId: 'c1', content: 'r' }),
    [{ type: 'function_call_output', call_id: 'c1', output: 'r' }],
  );
  assert.deepEqual(
    ResponsesInput.itemsOf({
      role: 'assistant',
      content: 'text',
      toolCalls: [toolCall('do')],
    }),
    [
      { role: 'assistant', content: 'text' },
      {
        type: 'function_call',
        call_id: 'id-do',
        name: 'do',
        arguments: '{}',
      },
    ],
  );
  assert.deepEqual(
    ResponsesInput.itemsOf({ role: 'assistant', content: '', toolCalls: [toolCall('do')] }),
    [
      {
        type: 'function_call',
        call_id: 'id-do',
        name: 'do',
        arguments: '{}',
      },
    ],
  );
  assert.deepEqual(ResponsesInput.itemsOf(userMessage('u')), [{ role: 'user', content: 'u' }]);
});

test('RoutePricing：自定义表叠加 / 精确与最长前缀 / 未定价族登记', () => {
  const merged = RoutePricing.mergeRoutePricing({
    custom: { inputPer1M: 9, outputPer1M: 9 },
    'gpt-4o': { inputPer1M: 1, outputPer1M: 1 },
  });
  assert.equal(merged.get('gpt-4o')?.inputPer1M, 1);
  assert.equal(merged.get('custom')?.outputPer1M, 9);
  assert.equal(RoutePricing.mergeRoutePricing().get('gpt-4o')?.inputPer1M, 2.5);

  const fallback = { inputPer1M: 1, outputPer1M: 3 };
  const exact = RoutePricing.resolve('gpt-4o', merged, fallback);
  assert.equal(exact.source, 'exact');
  assert.equal(exact.key, 'gpt-4o');
  const prefix = RoutePricing.resolve('gpt-4o-2026-01-01', merged, fallback);
  assert.equal(prefix.source, 'prefix');
  assert.equal(prefix.key, 'gpt-4o');
  const unknown = RoutePricing.resolve('totally-unknown', merged, fallback);
  assert.equal(unknown.source, 'fallback');
  assert.equal(unknown.key, null);

  assert.equal(RoutePricing.unpricedDefaultFor('qwen-plus')?.key, 'qwen');
  assert.equal(RoutePricing.unpricedDefaultFor('qwen3-coder-plus')?.key, 'qwen3-coder-plus');
  assert.equal(RoutePricing.unpricedDefaultFor('gpt-4o'), null);
});
