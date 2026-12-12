/**
 * 模型适配器的 wire 完整性与工具配对（2026-11-07 审计 P0 回归）。
 *
 * 覆盖三条真实会 400 / 会静默半截执行的缺陷：
 *  A. Anthropic 工具轮：assistant.tool_use 与 user.tool_result 必须按 id 配对；
 *  B. Anthropic 断流：EOF 前没有 message_stop / stop_reason ⇒ 必须失败（不得返回半截结果）；
 *  C. OpenAI 兼容畸形帧：必须抛结构化 ModelCallError（不得裸 SyntaxError）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ResponsesModel } from '../../src/kernel/adapters/model/responsesModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { RetryingModel } from '../../src/kernel/adapters/model/retryingModel.ts';
import type { ModelRequest, ToolInputDelta } from '../../src/contracts/ports/model/model.ts';

/** 在 fetch 被替换的作用域内跑一段逻辑（结束后必定还原）。 */
const withFetch = async (
  impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  run: () => Promise<void>,
): Promise<void> => {
  const original = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
};

const sseResponse = (frames: readonly string[]): Response =>
  new Response(frames.join('\n\n') + '\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

const request = (messages: ModelRequest['messages']): ModelRequest => ({ messages, tools: [] });

test('OpenAI 错误后的计费尾帧仍入账，不转发尾部文本或工具增量', async () => {
  const texts: string[] = [];
  const tools: ToolInputDelta[] = [];
  await withFetch(async () => sseResponse([
    'data: ' + JSON.stringify({ error: { code: '400001', message: 'The request is invalid.' } }),
    'data: ' + JSON.stringify({ choices: [{ delta: { content: '不得当作成功', tool_calls: [{ index: 0, function: { name: 'shell', arguments: '{}' } }] } }] }),
    'data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 1801, completion_tokens: 2531, total_tokens: 4325 } }),
    'data: [DONE]',
  ]), async () => {
    const model = new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'test' });
    await assert.rejects(model.stream(request([{ role: 'user', content: 'hello' }]), {
      onText: (text) => texts.push(text), onToolInput: (delta) => tools.push(delta),
    }), (error: unknown) => error instanceof ModelCallError && error.status === 400 && !error.retryable &&
      error.usage?.promptTokens === 1801 && error.usage.completionTokens === 2531 && error.usage.totalTokens === 4332);
  });
  assert.deepEqual(texts, []);
  assert.deepEqual(tools, []);
});

test('OpenAI EOF 不完整仍失败，但已返回的用量不能丢失', async () => {
  await withFetch(async () => sseResponse([
    'data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }),
  ]), async () => {
    const model = new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'test' });
    await assert.rejects(model.stream(request([{ role: 'user', content: 'hello' }]), { onText: () => undefined }),
      (error: unknown) => error instanceof ModelCallError && error.usage?.totalTokens === 12);
  });
});

test('OpenAI 流中无效请求不可重试，并保留错误前已返回的用量', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    return sseResponse(['data: ' + JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      error: { code: '400001', message: 'The request is invalid: check required fields and request format.' } })]);
  }, async () => {
    const model = new RetryingModel(new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'test' }),
      { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, async () => undefined);
    await assert.rejects(model.stream!(request([{ role: 'user', content: 'hello' }]), { onText: () => undefined }),
      (error: unknown) => error instanceof ModelCallError && error.status === 400 && !error.retryable &&
        error.usage?.totalTokens === 12);
  });
  assert.equal(calls, 1);
});

test('OpenAI 临时流错误后成功，用量累计包含失败尝试', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    return calls === 1 ? sseResponse(['data: ' + JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      error: { type: 'overloaded_error', message: 'busy' } })]) : sseResponse([
        'data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } }), 'data: [DONE]']);
  }, async () => {
    const model = new RetryingModel(new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'test' }),
      { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, async () => undefined);
    const output = await model.stream!(request([{ role: 'user', content: 'hello' }]), { onText: () => undefined });
    assert.equal(output.text, 'ok');
    assert.equal(output.usage?.totalTokens, 20);
  });
  assert.equal(calls, 2);
});

test('Anthropic：assistant.tool_use 与 tool.tool_result 按 id 配对（工具轮不再 400）', async () => {
  const bodies: Record<string, unknown>[] = [];
  await withFetch(
    async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-test',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
    async () => {
      const model = new AnthropicModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'claude-test',
      });
      await model.generate(
        request([
          { role: 'user', content: '读一下 a.ts' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'toolu_1', name: 'read_file', arguments: { path: 'a.ts' } }],
          },
          { role: 'tool', content: 'file body', toolCallId: 'toolu_1' },
        ]),
      );
    },
  );
  const messages = bodies[0]?.['messages'] as { role: string; content: unknown }[];
  assert.deepEqual(messages[1]?.content, [
    { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } },
  ]);
  assert.deepEqual(messages[2]?.content, [
    { type: 'tool_result', tool_use_id: 'toolu_1', content: 'file body' },
  ]);
});

test('Anthropic：断流（无 message_stop / stop_reason）必须 fail-closed', async () => {
  await withFetch(
    async () =>
      sseResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"半截"}}',
      ]),
    async () => {
      const model = new AnthropicModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'claude-test',
      });
      await assert.rejects(
        model.stream(request([{ role: 'user', content: 'hi' }]), { onText: () => {} }),
        (error: unknown) => error instanceof ModelCallError && error.retryable === false,
      );
    },
  );
});

test('OpenAI 兼容：畸形 SSE 帧抛结构化 ModelCallError（不裸 SyntaxError）', async () => {
  await withFetch(
    async () => sseResponse(['data: {not-json']),
    async () => {
      const model = new OpenAiCompatibleModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'openai-test',
      });
      await assert.rejects(
        model.stream(request([{ role: 'user', content: 'hi' }]), { onText: () => {} }),
        (error: unknown) => error instanceof ModelCallError && error.retryable === false,
      );
    },
  );
});

/** Responses 适配器工厂（流式用例共用）。 */
const responsesModel = (): ResponsesModel =>
  new ResponsesModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'responses-test' });

test('Responses：只有 data 行的合法流（无 event:）也能被正确分派', async () => {
  const completed = {
    id: 'resp_1',
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello world' }] }],
  };
  const frames = [
    `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'He' })}`,
    `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'llo' })}`,
    `data: ${JSON.stringify({ type: 'response.completed', response: completed })}`,
  ];
  await withFetch(
    async () => sseResponse(frames),
    async () => {
      const deltas: string[] = [];
      const output = await responsesModel().stream(request([{ role: 'user', content: 'hi' }]), {
        onText: (text) => {
          deltas.push(text);
        },
      });
      assert.deepEqual(deltas, ['He', 'llo']);
      assert.equal(output.text, 'Hello world');
    },
  );
});

test('Responses：无法解析的 data 帧必须抛结构化 ModelCallError（不静默丢帧）', async () => {
  await withFetch(
    async () => sseResponse(['data: {not-json']),
    async () => {
      await assert.rejects(
        responsesModel().stream(request([{ role: 'user', content: 'hi' }]), { onText: () => {} }),
        (error: unknown) => error instanceof ModelCallError && error.retryable === false,
      );
    },
  );
});

test('Responses：终态流负载缺失或畸形 output 必须结构化失败', async () => {
  for (const type of ['response.completed', 'response.incomplete']) {
    for (const response of [{ id: 'invalid' }, { id: 'invalid', output: [] }, { output: [null] }, { output: 'invalid' }, null]) {
      await withFetch(
        async () => sseResponse([`data: ${JSON.stringify({ type, response })}`]),
        async () => {
          const model = responsesModel();
          await assert.rejects(
            model.stream(request([{ role: 'user', content: 'hi' }]), { onText: () => {} }),
            (error: unknown) => error instanceof ModelCallError && error.retryable === false,
          );
          assert.equal(model.responseId(), undefined);
        },
      );
    }
  }
});

test('Responses：response.failed 保留嵌套错误消息及可重试分类', async () => {
  await withFetch(
    async () => sseResponse([`data: ${JSON.stringify({
      type: 'response.failed',
      response: { id: 'resp_failed', status: 'failed', error: { code: 'rate_limit_exceeded', message: 'upstream rate limited' } },
    })}`]),
    async () => {
      await assert.rejects(
        responsesModel().stream(request([{ role: 'user', content: 'hi' }]), { onText: () => {} }),
        (error: unknown) => error instanceof ModelCallError && error.status === 429 && error.retryable === true && /upstream rate limited/u.test(error.message),
      );
    },
  );
});

test('Responses：合法 incomplete 终态保留文本与输出截断原因', async () => {
  const response = {
    id: 'resp_truncated', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'partial answer' }] }],
  };
  await withFetch(
    async () => sseResponse([`data: ${JSON.stringify({ type: 'response.incomplete', response })}`]),
    async () => {
      const model = responsesModel();
      const output = await model.stream(request([{ role: 'user', content: 'hi' }]), { onText: () => {} });
      assert.equal(output.text, 'partial answer');
      assert.equal(output.finishReason, 'length');
      assert.equal(model.responseId(), response.id);
    },
  );
});

test('Responses：response.output_item.added + function_call_arguments.delta 推送 onToolInput', async () => {
  const completed = {
    id: 'resp_2',
    status: 'completed',
    output: [
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'read_file',
        arguments: '{"path":"a.ts"}',
      },
    ],
  };
  const frames = [
    `data: ${JSON.stringify({
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        type: 'function_call',
        id: 'fc_1',
        call_id: 'call_1',
        name: 'read_file',
        arguments: '',
      },
    })}`,
    `data: ${JSON.stringify({
      type: 'response.function_call_arguments.delta',
      item_id: 'fc_1',
      output_index: 0,
      delta: '{"path":',
    })}`,
    `data: ${JSON.stringify({
      type: 'response.function_call_arguments.delta',
      item_id: 'fc_1',
      output_index: 0,
      delta: '"a.ts"}',
    })}`,
    `data: ${JSON.stringify({ type: 'response.completed', response: completed })}`,
  ];
  await withFetch(
    async () => sseResponse(frames),
    async () => {
      const deltas: ToolInputDelta[] = [];
      const output = await responsesModel().stream(request([{ role: 'user', content: 'hi' }]), {
        onText: () => {},
        onToolInput: (delta) => {
          deltas.push(delta);
        },
      });
      const last = deltas[deltas.length - 1];
      assert.equal(last?.id, 'call_1');
      assert.equal(last?.name, 'read_file');
      assert.equal(last?.partialJson, '{"path":"a.ts"}');
      assert.equal(output.toolCalls?.[0]?.id, 'call_1');
      assert.deepEqual(output.toolCalls?.[0]?.arguments, { path: 'a.ts' });
    },
  );
});

test('Anthropic：流式没有任何文本增量时省略 output.text（与 OpenAI 通路对齐）', async () => {
  await withFetch(
    async () =>
      sseResponse([
        'event: message_delta\ndata: ' +
          JSON.stringify({
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { input_tokens: 3, output_tokens: 5 },
          }),
        'event: message_stop\ndata: ' + JSON.stringify({ type: 'message_stop' }),
      ]),
    async () => {
      const model = new AnthropicModel({
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'claude-test',
      });
      const output = await model.stream(request([{ role: 'user', content: 'hi' }]), {
        onText: () => {},
      });
      assert.equal(output.text, undefined);
      assert.equal(output.usage?.completionTokens, 5);
    },
  );
});

test('OpenAI 流：完整 usage 之后的残缺 usage 帧不得抹掉已得用量', async () => {
  await withFetch(async () => sseResponse([
    'data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }),
    'data: ' + JSON.stringify({ choices: [], usage: { total_tokens: 99 } }),
    'data: [DONE]',
  ]), async () => {
    const model = new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: '[REDACTED]', model: 'test' });
    const output = await model.stream(request([{ role: 'user', content: 'hello' }]), { onText: () => undefined });
    assert.equal(output.usage?.promptTokens, 10, '残缺帧不得把 promptTokens 抹成 undefined');
    assert.equal(output.usage?.completionTokens, 2);
    assert.equal(output.usage?.totalTokens, 12);
  });
});
