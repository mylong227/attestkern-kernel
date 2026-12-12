/**
 * 流式工具调用的槽位合并与参数诊断（2026-11-08 审计 P0-4 / P1-5 / P1-6 回归）。
 *
 * A. OpenAI 兼容流省略 `tool_calls[].index` 时，两条不同调用不得被合并成一条；
 * B. Anthropic 流漏发 `content_block.id` 时按块序合成确定性 id（不得整条丢弃）；
 * C. Responses 非流式的截断参数必须带 `parseError`（执行器据此 fail-closed）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import { GeminiModel } from '../../src/kernel/adapters/model/geminiModel.ts';
import { LlamaCppModel } from '../../src/kernel/adapters/model/llamaCppModel.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ResponsesModel } from '../../src/kernel/adapters/model/responsesModel.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';

/** 一条最小请求。 */
const request: ModelRequest = { messages: [{ role: 'user', content: 'hi' }], tools: [] };

/** 把若干完整 SSE 帧拼成一个流式响应（帧之间以空行分隔）。 */
const sseResponse = (frames: readonly string[]): Response =>
  new Response(frames.join('\n\n') + '\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

/** 在 fetch 被替换的作用域内跑一段逻辑（结束后必定还原）。 */
const withFetch = async (make: () => Response, run: () => Promise<void>): Promise<void> => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => make()) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
};

/** OpenAI 兼容适配器工厂。 */
const openAi = (): OpenAiCompatibleModel =>
  new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'openai-test' });

test('OpenAI 流：省略 index 的两条调用（各自带 id）必须保持为两条', async () => {
  const frames = [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              { id: 'call_a', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } },
            ],
          },
        },
      ],
    })}`,
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              { id: 'call_b', function: { name: 'list_dir', arguments: '{"dir":"."}' } },
            ],
          },
        },
      ],
    })}`,
    `data: ${JSON.stringify({ choices: [{ finish_reason: 'tool_calls' }] })}`,
    'data: [DONE]',
  ];
  await withFetch(
    () => sseResponse(frames),
    async () => {
      const output = await openAi().stream(request, { onText: () => {} });
      assert.equal(output.toolCalls?.length, 2);
      assert.deepEqual(
        output.toolCalls?.map((call) => ({
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          parseError: call.parseError,
        })),
        [
          {
            id: 'call_a',
            name: 'read_file',
            arguments: { path: 'a.ts' },
            parseError: undefined,
          },
          {
            id: 'call_b',
            name: 'list_dir',
            arguments: { dir: '.' },
            parseError: undefined,
          },
        ],
      );
    },
  );
});

test('OpenAI 流：带 index 的参数分片仍累积到同一调用', async () => {
  const frames = [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_a', function: { name: 'read_file', arguments: '{"path":' } },
            ],
          },
        },
      ],
    })}`,
    `data: ${JSON.stringify({
      choices: [
        { delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] } },
      ],
    })}`,
    `data: ${JSON.stringify({ choices: [{ finish_reason: 'tool_calls' }] })}`,
    'data: [DONE]',
  ];
  await withFetch(
    () => sseResponse(frames),
    async () => {
      const output = await openAi().stream(request, { onText: () => {} });
      assert.equal(output.toolCalls?.length, 1);
      assert.equal(output.toolCalls?.[0]?.id, 'call_a');
      assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts' });
      assert.equal(output.toolCalls?.[0]?.parseError, undefined);
    },
  );
});

test('Anthropic 流：tool_use 漏发 id 时合成确定性 id（不丢弃调用）', async () => {
  const frames = [
    'event: content_block_start\ndata: ' +
      JSON.stringify({
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', name: 'read_file' },
      }),
    'event: content_block_delta\ndata: ' +
      JSON.stringify({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"path":"a.ts"}' },
      }),
    'event: message_stop\ndata: ' + JSON.stringify({ type: 'message_stop' }),
  ];
  await withFetch(
    () => sseResponse(frames),
    async () => {
      const model = new AnthropicModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'claude-test',
      });
      const output = await model.stream(request, { onText: () => {} });
      assert.equal(output.toolCalls?.length, 1);
      // 2026-12-12 CR5：合成 id 带进程/实例随机域（唯一域从「实例」扩到「进程×实例」）。
      assert.match(String(output.toolCalls?.[0]?.id), /^anthropic-tool-[0-9a-z]+-[0-9a-f]{8}-[0-9a-f]{6}-0$/u);
      assert.equal(output.toolCalls?.[0]?.name, 'read_file');
      assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts' });
    },
  );
});

test('Responses 非流式：截断的工具参数带 parseError（执行器可 fail-closed）', async () => {
  await withFetch(
    () =>
      new Response(
        JSON.stringify({
          id: 'resp_1',
          status: 'completed',
          output: [
            {
              type: 'function_call',
              call_id: 'call_1',
              name: 'read_file',
              arguments: '{"path":',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    async () => {
      const model = new ResponsesModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'responses-test',
      });
      const output = await model.generate(request);
      assert.equal(output.toolCalls?.length, 1);
      assert.equal(output.toolCalls?.[0]?.name, 'read_file');
      assert.notEqual(output.toolCalls?.[0]?.parseError, undefined);
    },
  );
});

test('Responses：usage 缺主计数时必须整条缺席（不得伪造成 0 用量）', async () => {
  await withFetch(
    () =>
      new Response(
        JSON.stringify({
          id: 'resp_1',
          status: 'completed',
          output: [{ type: 'function_call', call_id: 'c1', name: 'read_file', arguments: '{}' }],
          usage: {},
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    async () => {
      const model = new ResponsesModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'responses-test',
      });
      const output = await model.generate(request);
      assert.equal(output.usage, undefined, '缺 input/output tokens 时不得产出 {0,0,0}');
    },
  );
});

test('Gemini 流：无服务端 id 的两条同名调用必须保持为两条（不得按名字合并）', async () => {
  const frames = [
    `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ functionCall: { name: 'read_file', args: { path: 'a.ts' } } }] } }],
    })}`,
    `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ functionCall: { name: 'read_file', args: { path: 'b.ts' } } }] } }],
    })}`,
    `data: ${JSON.stringify({ candidates: [{ finishReason: 'STOP' }] })}`,
  ];
  await withFetch(
    () => sseResponse(frames),
    async () => {
      const model = new GeminiModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'gemini-test' });
      const output = await model.stream(request, { onText: () => {} });
      assert.equal(output.toolCalls?.length, 2);
      assert.deepEqual(
        output.toolCalls?.map((call) => call.arguments),
        [{ path: 'a.ts' }, { path: 'b.ts' }],
      );
    },
  );
});

test('Gemini 流：显式 id 的分片参数合并为同一条调用', async () => {
  const frames = [
    `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ functionCall: { id: 'g1', name: 'read_file', args: { path: 'a.ts' } } }] } }],
    })}`,
    `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ functionCall: { id: 'g1', name: 'read_file', args: { line: 3 } } }] } }],
    })}`,
    `data: ${JSON.stringify({ candidates: [{ finishReason: 'STOP' }] })}`,
  ];
  await withFetch(
    () => sseResponse(frames),
    async () => {
      const model = new GeminiModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'gemini-test' });
      const output = await model.stream(request, { onText: () => {} });
      assert.equal(output.toolCalls?.length, 1);
      assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts', line: 3 });
    },
  );
});

test('llama.cpp 流：未解析参数字符串的分片续传仍累积到同一调用', async () => {
  const lines = [
    JSON.stringify({
      message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: '{"path":' } }] },
      done: false,
    }),
    JSON.stringify({
      message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: '"a.ts"}' } }] },
      done: true,
    }),
  ];
  await withFetch(
    () => new Response(lines.join('\n') + '\n', { status: 200 }),
    async () => {
      const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'llama-test' });
      const output = await model.stream(request, { onText: () => {} });
      assert.equal(output.toolCalls?.length, 1);
      assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts' });
    },
  );
});

test('llama.cpp 流：无 index 的两条同名完整调用必须保持为两条', async () => {
  const lines = [
    JSON.stringify({
      message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.ts' } } }] },
      done: false,
    }),
    JSON.stringify({
      message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'b.ts' } } }] },
      done: true,
    }),
  ];
  await withFetch(
    () => new Response(lines.join('\n') + '\n', { status: 200 }),
    async () => {
      const model = new LlamaCppModel({ baseUrl: 'http://model.test', model: 'llama-test' });
      const output = await model.stream(request, { onText: () => {} });
      assert.equal(output.toolCalls?.length, 2);
      assert.deepEqual(
        output.toolCalls?.map((call) => call.arguments),
        [{ path: 'a.ts' }, { path: 'b.ts' }],
      );
    },
  );
});
