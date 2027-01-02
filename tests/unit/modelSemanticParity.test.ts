/**
 * 跨模型语义一致性（EX-01 步骤 2 / 3）。
 *
 * 同一业务用例，给每个协议一份**合法的响应片段**，经真实编解码器 + 模拟传输（替换全局 fetch，不联网），
 * 比较归一后的文本、工具参数、调用编号、终止原因与用量。差异只允许留在各自的 wire 解析里。
 *
 * 传输边界：工具参数分片、重复结束帧、缺用量、流中断、取消、截断的工具调用。
 * 本文件是编解码器能力基线 `MODEL_CODEC_CAPABILITIES` 里 `controlled-pass` 格的证据来源：
 * 改了某个协议的行为，必须同步改这里与基线。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import { GeminiModel } from '../../src/kernel/adapters/model/geminiModel.ts';
import { LlamaCppModel } from '../../src/kernel/adapters/model/llamaCppModel.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ResponsesModel } from '../../src/kernel/adapters/model/responsesModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import type {
  ModelPort,
  ModelRequest,
  ModelResponseFormat,
  ModelUsage,
} from '../../src/contracts/ports/model/model.ts';

type Body = Record<string, unknown>;
type StructuredKind = 'json-object' | 'json-schema';

interface Codec {
  readonly id: string;
  readonly create: () => ModelPort;
  /** 非流式：文本 + 用量（含缓存读 2）。 */
  readonly text: unknown;
  /** 非流式：同上但没有 usage。 */
  readonly noUsage: unknown;
  /** 非流式：两个工具调用。 */
  readonly tools: unknown;
  readonly ndjson: boolean;
  /** 流式两片文本（不含终止）。 */
  readonly streamText: readonly string[];
  /** 流式终止 + 用量。 */
  readonly streamTerminal: readonly string[];
  /** 流式：一个工具调用的参数分片（不含终止）。 */
  readonly streamTool: readonly string[];
  /** 工具调用流专用的终止帧；缺省沿用 `streamTerminal`。 */
  readonly streamToolTerminal?: readonly string[] | undefined;
  /** 非流式两个调用应得到的调用编号；本地协议无编号时为 synthesized。 */
  readonly toolIds: readonly string[] | 'synthesized';
  /** 文本用量里应读到的缓存命中；协议没有该字段时 undefined。 */
  readonly cacheRead: number | undefined;
  /** 请求侧投影：图像是否发出、PDF / 文本文件各走哪条路。 */
  readonly wire: {
    readonly image: (body: string) => boolean;
    readonly pdf: 'native' | 'note' | 'dropped';
    readonly textFile: 'note' | 'dropped';
    readonly structured: (body: Body) => readonly StructuredKind[];
  };
}

const USAGE = { promptTokens: 3, completionTokens: 2, totalTokens: 5 } as const;
const SCHEMA_ANSWER: ModelResponseFormat = {
  kind: 'json-schema',
  name: 'answer',
  schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
};
const ATTACHMENTS = {
  images: [{ data: 'AAA', mediaType: 'image/png' }],
  files: [
    { name: 'doc.pdf', mediaType: 'application/pdf', data: 'BBB' },
    { name: 'notes.txt', mediaType: 'text/plain', data: 'CCC' },
  ],
} as const;

const request = (extra: Partial<ModelRequest> = {}): ModelRequest =>
  ({ messages: [{ role: 'user', content: 'hi' }], tools: [], ...extra });

const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const sseResponse = (frames: readonly string[]): Response =>
  new Response(frames.join('\n\n') + '\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });

const ndjsonResponse = (lines: readonly string[]): Response =>
  new Response(lines.join('\n') + '\n', { status: 200, headers: { 'content-type': 'application/x-ndjson' } });

const frame = (payload: unknown): string => `data: ${JSON.stringify(payload)}`;
const event = (type: string, payload: unknown): string => `event: ${type}\ndata: ${JSON.stringify(payload)}`;

/** 在 fetch 被替换的作用域内跑一段逻辑，收集请求体。 */
const withFetch = async <T>(
  make: (init?: RequestInit) => Response,
  run: (bodies: readonly Body[]) => Promise<T>,
): Promise<T> => {
  const original = globalThis.fetch;
  const bodies: Body[] = [];
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body) as Body);
    return make(init);
  }) as typeof fetch;
  try {
    return await run(bodies);
  } finally {
    globalThis.fetch = original;
  }
};

const usageOf = (usage: ModelUsage | undefined): unknown =>
  usage === undefined ? undefined : {
    promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
  };

const callsOf = (output: Awaited<ReturnType<ModelPort['generate']>>) =>
  (output.toolCalls ?? []).map((call) => ({ name: call.name, arguments: call.arguments, parseError: call.parseError }));

const EXPECTED_CALLS = [
  { name: 'read_file', arguments: { path: 'a.ts' }, parseError: undefined },
  { name: 'list_dir', arguments: { dir: '.' }, parseError: undefined },
];

/** 首帧之后挂起，直到调用方取消才让响应体出错（模拟协作式取消传到传输层）。 */
const hangAfterFirst = (codec: Codec, init: RequestInit | undefined): Response => {
  const separator = codec.ndjson ? '\n' : '\n\n';
  const signal = init?.signal ?? undefined;
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new TextEncoder().encode(codec.streamText[0] + separator));
      signal?.addEventListener('abort', () => {
        stream.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      }, { once: true });
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': codec.ndjson ? 'application/x-ndjson' : 'text/event-stream' },
  });
};

const streamResponse = (codec: Codec, frames: readonly string[]): Response =>
  (codec.ndjson ? ndjsonResponse : sseResponse)(frames);

const openAiUsage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, prompt_tokens_details: { cached_tokens: 2 } };
const responsesUsage = { input_tokens: 3, output_tokens: 2, total_tokens: 5, input_tokens_details: { cached_tokens: 2 } };
const geminiUsage = { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5, cachedContentTokenCount: 2 };
const ollamaUsage = { prompt_eval_count: 3, eval_count: 2 };

const codecs: readonly Codec[] = [
  {
    id: 'openai',
    create: () => new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'parity-test' }),
    text: {
      choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }], usage: openAiUsage,
    },
    noUsage: { choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }] },
    tools: {
      choices: [{
        message: {
          role: 'assistant', content: null,
          tool_calls: [
            { id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } },
            { id: 'call_b', type: 'function', function: { name: 'list_dir', arguments: '{"dir":"."}' } },
          ],
        },
        finish_reason: 'tool_calls',
      }],
      usage: openAiUsage,
    },
    ndjson: false,
    streamText: [frame({ choices: [{ delta: { content: 'He' } }] }), frame({ choices: [{ delta: { content: 'llo' } }] })],
    streamTerminal: [frame({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: openAiUsage }), 'data: [DONE]'],
    streamTool: [
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'read_file', arguments: '{"path":' } }] } }] }),
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] } }] }),
    ],
    toolIds: ['call_a', 'call_b'],
    cacheRead: 2,
    wire: {
      image: (body) => body.includes('"image_url"') && body.includes('AAA'),
      pdf: 'note',
      textFile: 'note',
      structured: (body) => {
        const format = body['response_format'] as Body | undefined;
        if (format === undefined) return [];
        return format['type'] === 'json_object' ? ['json-object'] : ['json-schema'];
      },
    },
  },
  {
    id: 'anthropic',
    create: () => new AnthropicModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'parity-test' }),
    text: {
      id: 'msg_1', type: 'message', role: 'assistant', model: 'parity-test',
      content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 },
    },
    noUsage: {
      id: 'msg_1', type: 'message', role: 'assistant', model: 'parity-test',
      content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn',
    },
    tools: {
      content: [
        { type: 'tool_use', id: 'toolu_a', name: 'read_file', input: { path: 'a.ts' } },
        { type: 'tool_use', id: 'toolu_b', name: 'list_dir', input: { dir: '.' } },
      ],
      stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 2 },
    },
    ndjson: false,
    streamText: [
      event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'He' } }),
      event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'llo' } }),
    ],
    streamTerminal: [
      event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 3, output_tokens: 2 } }),
      event('message_stop', { type: 'message_stop' }),
    ],
    streamTool: [
      event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_a', name: 'read_file' } }),
      event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":' } }),
      event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"a.ts"}' } }),
    ],
    toolIds: ['toolu_a', 'toolu_b'],
    cacheRead: 2,
    wire: {
      image: (body) => body.includes('"type":"image"') && body.includes('AAA'),
      pdf: 'native',
      textFile: 'note',
      structured: (body) => {
        const choice = body['tool_choice'] as Body | undefined;
        return choice === undefined ? [] : [choice['name'] === 'structured_output' ? 'json-object' : 'json-schema'];
      },
    },
  },
  {
    id: 'responses',
    create: () => new ResponsesModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'parity-test' }),
    text: {
      id: 'resp_1', status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }], usage: responsesUsage,
    },
    noUsage: { id: 'resp_1', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }] },
    tools: {
      id: 'resp_2', status: 'completed',
      output: [
        { type: 'function_call', call_id: 'call_a', name: 'read_file', arguments: '{"path":"a.ts"}' },
        { type: 'function_call', call_id: 'call_b', name: 'list_dir', arguments: '{"dir":"."}' },
      ],
      usage: responsesUsage,
    },
    ndjson: false,
    streamText: [frame({ type: 'response.output_text.delta', delta: 'He' }), frame({ type: 'response.output_text.delta', delta: 'llo' })],
    streamTerminal: [frame({
      type: 'response.completed',
      response: {
        id: 'resp_1', status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }], usage: responsesUsage,
      },
    })],
    streamTool: [
      frame({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_1', call_id: 'call_a', name: 'read_file', arguments: '' } }),
      frame({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: '{"path":' }),
      frame({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: '"a.ts"}' }),
    ],
    // Responses 的工具参数以终态负载为准（分片只喂 onToolInput）。
    streamToolTerminal: [frame({
      type: 'response.completed',
      response: {
        id: 'resp_3', status: 'completed',
        output: [{ type: 'function_call', call_id: 'call_a', name: 'read_file', arguments: '{"path":"a.ts"}' }],
        usage: responsesUsage,
      },
    })],
    toolIds: ['call_a', 'call_b'],
    cacheRead: 2,
    wire: {
      image: (body) => body.includes('AAA'),
      pdf: 'dropped',
      textFile: 'dropped',
      structured: (body) => {
        const text = body['text'] as Body | undefined;
        const format = text?.['format'] as Body | undefined;
        if (format === undefined) return [];
        return format['type'] === 'json_object' ? ['json-object'] : ['json-schema'];
      },
    },
  },
  {
    id: 'gemini',
    create: () => new GeminiModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'parity-test' }),
    text: {
      candidates: [{ content: { role: 'model', parts: [{ text: 'Hello' }] }, finishReason: 'STOP' }], usageMetadata: geminiUsage,
    },
    noUsage: { candidates: [{ content: { role: 'model', parts: [{ text: 'Hello' }] }, finishReason: 'STOP' }] },
    tools: {
      candidates: [{
        content: {
          role: 'model',
          parts: [
            { functionCall: { id: 'g_a', name: 'read_file', args: { path: 'a.ts' } } },
            { functionCall: { id: 'g_b', name: 'list_dir', args: { dir: '.' } } },
          ],
        },
        finishReason: 'STOP',
      }],
      usageMetadata: geminiUsage,
    },
    ndjson: false,
    streamText: [
      frame({ candidates: [{ content: { parts: [{ text: 'He' }] } }] }),
      frame({ candidates: [{ content: { parts: [{ text: 'llo' }] } }] }),
    ],
    streamTerminal: [frame({ candidates: [{ finishReason: 'STOP' }], usageMetadata: geminiUsage }), 'data: [DONE]'],
    streamTool: [
      frame({ candidates: [{ content: { parts: [{ functionCall: { id: 'g_a', name: 'read_file', args: { path: 'a.ts' } } }] } }] }),
    ],
    toolIds: ['g_a', 'g_b'],
    cacheRead: 2,
    wire: {
      image: (body) => body.includes('inlineData') && body.includes('AAA'),
      pdf: 'native',
      textFile: 'note',
      structured: (body) => {
        const config = body['generationConfig'] as Body | undefined;
        if (config?.['responseMimeType'] !== 'application/json') return [];
        return [config['responseJsonSchema'] === undefined ? 'json-object' : 'json-schema'];
      },
    },
  },
  {
    id: 'llamacpp',
    create: () => new LlamaCppModel({ baseUrl: 'http://model.test', model: 'parity-test' }),
    text: { message: { role: 'assistant', content: 'Hello' }, done: true, done_reason: 'stop', ...ollamaUsage },
    noUsage: { message: { role: 'assistant', content: 'Hello' }, done: true, done_reason: 'stop' },
    tools: {
      message: {
        role: 'assistant', content: '',
        tool_calls: [
          { function: { name: 'read_file', arguments: { path: 'a.ts' } } },
          { function: { name: 'list_dir', arguments: { dir: '.' } } },
        ],
      },
      done: true, done_reason: 'tool_calls', ...ollamaUsage,
    },
    ndjson: true,
    streamText: [
      JSON.stringify({ message: { content: 'He' }, done: false }),
      JSON.stringify({ message: { content: 'llo' }, done: false }),
    ],
    streamTerminal: [JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', ...ollamaUsage })],
    streamTool: [
      JSON.stringify({ message: { content: '', tool_calls: [{ function: { name: 'read_file', arguments: '{"path":' } }] }, done: false }),
      JSON.stringify({ message: { content: '', tool_calls: [{ function: { name: 'read_file', arguments: '"a.ts"}' } }] }, done: false }),
    ],
    toolIds: 'synthesized',
    cacheRead: undefined,
    wire: {
      image: (body) => body.includes('"images":["AAA"]'),
      pdf: 'dropped',
      textFile: 'dropped',
      structured: (body) => {
        const format = body['format'];
        if (format === undefined) return [];
        return [format === 'json' ? 'json-object' : 'json-schema'];
      },
    },
  },
];

const isBrokenStream = (error: unknown): boolean =>
  error instanceof ModelCallError && error.retryable === false;

for (const codec of codecs) {
  test(`${codec.id}：非流式文本 / 用量 / 缓存读 / 结束原因归一`, async () => {
    await withFetch(() => jsonResponse(codec.text), async () => {
      const output = await codec.create().generate(request());
      assert.equal(output.text, 'Hello');
      assert.deepEqual(usageOf(output.usage), USAGE);
      assert.equal(output.usage?.estimated, undefined, '端点回传的用量不得标成估算');
      assert.equal(output.usage?.cachedPromptTokens, codec.cacheRead);
      assert.equal(output.finishReason, 'stop');
    });
  });

  test(`${codec.id}：缺用量时 usage 整条缺席，不臆造 0`, async () => {
    await withFetch(() => jsonResponse(codec.noUsage), async () => {
      const output = await codec.create().generate(request());
      assert.equal(output.text, 'Hello');
      assert.equal(output.usage, undefined);
    });
  });

  test(`${codec.id}：两个工具调用归一（编号 / 名称 / 参数）`, async () => {
    await withFetch(() => jsonResponse(codec.tools), async () => {
      const output = await codec.create().generate(request());
      assert.deepEqual(callsOf(output), EXPECTED_CALLS);
      assert.equal(output.toolCalls?.length, 2);
      if (codec.toolIds === 'synthesized') {
        const ids = (output.toolCalls ?? []).map((call) => call.id);
        assert.equal(new Set(ids).size, 2, '本地协议无编号时适配器必须合成互不相同的编号');
      } else {
        assert.deepEqual((output.toolCalls ?? []).map((call) => call.id), codec.toolIds);
      }
    });
  });

  test(`${codec.id}：流式文本两片 + 用量；重复终止帧不重复文本、不破坏用量`, async () => {
    const deltas: string[] = [];
    await withFetch(() => streamResponse(codec, [...codec.streamText, ...codec.streamTerminal, ...codec.streamTerminal]), async () => {
      const output = await codec.create().stream!(request(), { onText: (text) => deltas.push(text) });
      assert.equal(output.text, 'Hello');
      assert.deepEqual(deltas, ['He', 'llo']);
      assert.deepEqual(usageOf(output.usage), USAGE);
      assert.equal(output.finishReason, 'stop');
    });
  });

  test(`${codec.id}：流式工具参数分片合并为一条可执行调用`, async () => {
    await withFetch(() => streamResponse(codec, [...codec.streamTool, ...(codec.streamToolTerminal ?? codec.streamTerminal)]), async () => {
      const output = await codec.create().stream!(request(), { onText: () => undefined });
      assert.deepEqual(callsOf(output), [{ name: 'read_file', arguments: { path: 'a.ts' }, parseError: undefined }]);
      assert.equal(output.toolCalls?.length, 1);
    });
  });

  test(`${codec.id}：流中断（无终止帧）必须失败，不返回半截文本`, async () => {
    const deltas: string[] = [];
    await withFetch(() => streamResponse(codec, codec.streamText), async () => {
      await assert.rejects(
        codec.create().stream!(request(), { onText: (text) => deltas.push(text) }),
        isBrokenStream,
      );
    });
    assert.deepEqual(deltas, ['He', 'llo'], '已投递的增量如实保留，但调用本身必须失败');
  });

  test(`${codec.id}：流中截断的工具调用不得作为结果返回`, async () => {
    await withFetch(() => streamResponse(codec, codec.streamTool), async () => {
      await assert.rejects(codec.create().stream!(request(), { onText: () => undefined }), isBrokenStream);
    });
  });

  test(`${codec.id}：取消后传输体出错、不再投递增量`, async () => {
    const controller = new AbortController();
    const deltas: string[] = [];
    await withFetch((init) => hangAfterFirst(codec, init), async () => {
      // 用量尚未到达即取消：适配器原样上抛 AbortError；到达后取消则带用量包成 ModelCallError。
      // 两种形态都不可重试，且都不得再投递增量。
      await assert.rejects(
        codec.create().stream!(request({ signal: controller.signal }), {
          onText: (text) => {
            deltas.push(text);
            controller.abort();
          },
        }),
        (error: unknown) => {
          const name = (error as { name?: string }).name;
          return name === 'AbortError' || (error instanceof ModelCallError && error.retryable === false && name === 'CancelledError');
        },
      );
    });
    assert.deepEqual(deltas, ['He']);
  });

  test(`${codec.id}：请求侧图像 / PDF / 文本文件按协议能力投影`, async () => {
    await withFetch(() => jsonResponse(codec.text), async (bodies) => {
      await codec.create().generate(request({
        messages: [{ role: 'user', content: '看附件', ...ATTACHMENTS }],
      }));
      const body = JSON.stringify(bodies[0]);
      assert.equal(codec.wire.image(body), codec.id !== 'responses', `${codec.id} 图像投影`);
      assert.equal(body.includes('BBB'), codec.wire.pdf === 'native', `${codec.id} PDF 内容`);
      assert.equal(body.includes('doc.pdf'), codec.wire.pdf === 'note', `${codec.id} PDF 说明`);
      assert.equal(body.includes('notes.txt'), codec.wire.textFile === 'note', `${codec.id} 文本文件说明`);
      assert.equal(body.includes('CCC'), false, '文本文件内容不以任何形式发送');
    });
  });

  test(`${codec.id}：结构化输出落到各自协议字段`, async () => {
    await withFetch(() => jsonResponse(codec.text), async (bodies) => {
      await codec.create().generate(request({ responseFormat: { kind: 'json-object' } }));
      await codec.create().generate(request({ responseFormat: SCHEMA_ANSWER }));
      assert.deepEqual(codec.wire.structured(bodies[0] ?? {}), ['json-object']);
      assert.deepEqual(codec.wire.structured(bodies[1] ?? {}), ['json-schema']);
    });
  });
}

test('Anthropic：缓存写入量归一到 cacheWritePromptTokens 并计入输入', async () => {
  await withFetch(() => jsonResponse({
    content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 4, cache_read_input_tokens: 2 },
  }), async () => {
    const output = await new AnthropicModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'parity-test' }).generate(request());
    assert.deepEqual(usageOf(output.usage), { promptTokens: 7, completionTokens: 2, totalTokens: 9 });
    assert.equal(output.usage?.cacheWritePromptTokens, 4);
    assert.equal(output.usage?.cachedPromptTokens, 2);
  });
});

test('mock：文本 / 单个工具调用 / 两档结构化输出与基线一致，没有流式', async () => {
  const model = new MockModel();
  assert.equal((model as ModelPort).stream, undefined);
  const first = await model.generate(request());
  assert.deepEqual(callsOf(first), [{ name: 'shell', arguments: { command: 'echo AttestKernel运行中' }, parseError: undefined }]);
  const second = await model.generate(request());
  assert.equal(second.text, '任务完成（模拟模型适配器输出）');
  assert.equal(second.usage, undefined, 'mock 不回传统量');
  const structured = await new MockModel().generate(request({ responseFormat: { kind: 'json-object' } }));
  assert.deepEqual(JSON.parse(structured.text ?? ''), { mock: true });
  const schema = await new MockModel().generate(request({ responseFormat: SCHEMA_ANSWER }));
  assert.deepEqual(JSON.parse(schema.text ?? ''), { ok: false }, '按 schema 类型给占位值，不走工具脚本');
});
