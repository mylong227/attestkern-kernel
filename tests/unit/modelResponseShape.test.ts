/**
 * 非流式响应的形状守卫与错误体回填（2026-11-08 审计 P0-1 / P1-2 回归）。
 *
 * A. 四个适配器的 `generate()` 收到 HTTP 200 + `{"error":{...}}` 或缺失必填字段时，
 *    必须抛 `ModelCallError(status=200, retryable=false)`，不得裸 TypeError / 静默空成功；
 * B. 400 的响应体必须进 `error.responseBody`（`StepRunner.isPromptTooLong` 的判据），
 *    四个适配器一致（此前 OpenAI 兼容通路丢了 body）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import { LlamaCppModel } from '../../src/kernel/adapters/model/llamaCppModel.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ResponsesModel } from '../../src/kernel/adapters/model/responsesModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { ModelResponseShape } from '../../src/kernel/adapters/model/modelResponseShape.ts';
import type { ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';

/** 一条最小请求（消息 + 空工具表）。 */
const request: ModelRequest = { messages: [{ role: 'user', content: 'hi' }], tools: [] };

/** 一个适配器用例：标签 + 工厂 + 该协议必填字段的畸形响应体列表。 */
interface ShapeCase {
  readonly label: string;
  readonly create: () => ModelPort;
  readonly invalidBodies: readonly unknown[];
}

const shapeCases: readonly ShapeCase[] = [
  {
    label: 'openai',
    create: () => new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'm' }),
    invalidBodies: [{}, { choices: [] }, { choices: [{}] }, { choices: [null] }],
  },
  {
    label: 'anthropic',
    create: () =>
      new AnthropicModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'claude-test' }),
    invalidBodies: [{}, { content: [] }, { content: [null] }],
  },
  {
    label: 'responses',
    create: () =>
      new ResponsesModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'responses-test' }),
    invalidBodies: [{}, { output: [] }, { output: [null] }],
  },
  {
    label: 'llamacpp',
    create: () => new LlamaCppModel({ baseUrl: 'http://model.test', model: 'local-test' }),
    invalidBodies: [{}, { message: null }, { message: [] }],
  },
];

/** 在 fetch 被替换为固定响应工厂的作用域内跑一段逻辑（结束后必定还原）。 */
const withFetch = async (make: () => Response, run: () => Promise<void>): Promise<void> => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => make()) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
};

/** 构造 JSON 响应。 */
const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

test('2xx 响应流读取失败不冒充正常生成，错误摘要有上限', async () => {
  const broken = () => new Response(new ReadableStream({ start: (controller) => controller.error('disconnected') }));
  for (const adapter of shapeCases) {
    await withFetch(broken, async () => {
      await assert.rejects(adapter.create().generate(request),
        (error: unknown) => error instanceof ModelCallError && !error.retryable, adapter.label);
    });
  }
  assert.equal(await ModelResponseShape.drainBounded(broken()), '<unreadable>');
  assert.equal(await ModelResponseShape.drainBounded(new Response(null)), '<unreadable>');
  const limit = ModelResponseShape.MAX_ERROR_BODY_BYTES;
  const legacy = Object.assign(new Response(null), { text: async () => 'y'.repeat(limit + 1) });
  assert.equal(await ModelResponseShape.drainBounded(legacy), 'y'.repeat(limit));
  const partial = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new TextEncoder().encode('prefix')),
    pull: (controller) => controller.error(new Error('connection reset')),
  });
  assert.equal(await ModelResponseShape.drainBounded(new Response(partial)), 'prefix');
  assert.equal((await ModelResponseShape.drainBounded(new Response('x'.repeat(limit + 1)))).length, limit);
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [String(i), 'x'.repeat(220)]));
  const summary = ModelResponseShape.boundedSummary({ first: ['text'], second: [many], ...many });
  assert.equal(summary.length, ModelResponseShape.MAX_BODY_CHARS);
  assert.match(ModelResponseShape.boundedSummary({ first: ['text'] }), /text/);
  assert.doesNotMatch(ModelResponseShape.boundedSummary({ nested: [many] }), /19=/);
});

test('形状守卫：2xx + error 信封 → 四个适配器都抛不可重试的 ModelCallError', async () => {
  for (const shapeCase of shapeCases) {
    await withFetch(
      () => jsonResponse({ error: { type: 'overloaded_error', message: 'busy' } }, 200),
      async () => {
        const model = shapeCase.create();
        await assert.rejects(
          model.generate(request),
          (error: unknown) =>
            error instanceof ModelCallError && error.status === 200 && error.retryable === false,
        );
      },
    );
  }
});

test('形状守卫：2xx 但必填字段缺失/为空数组 → 四个适配器都抛不可重试的 ModelCallError', async () => {
  for (const shapeCase of shapeCases) {
    for (const body of shapeCase.invalidBodies) {
      await withFetch(
        () => jsonResponse(body, 200),
        async () => {
          const model = shapeCase.create();
          await assert.rejects(
            model.generate(request),
            (error: unknown) =>
              error instanceof ModelCallError && error.status === 200 && error.retryable === false,
          );
        },
      );
    }
  }
});

test('错误体回填：400 的 responseBody 保留 “maximum context length”（四个适配器一致）', async () => {
  const overflowBody = {
    error: {
      message:
        "This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens.",
    },
  };
  for (const shapeCase of shapeCases) {
    await withFetch(
      () => jsonResponse(overflowBody, 400),
      async () => {
        const model = shapeCase.create();
        await assert.rejects(model.generate(request), (error: unknown) => {
          assert.ok(error instanceof ModelCallError);
          assert.equal(error.status, 400);
          assert.match(error.responseBody ?? '', /maximum context length/u);
          return true;
        });
      },
    );
  }
});
