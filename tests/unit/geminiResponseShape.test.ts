/**
 * Gemini 非流式 2xx 形状守卫（2026-11-08 审计 §5.4 回归）。
 *
 * Gemini 与其他四家适配器的语义差异：HTTP 200 可以**合法地没有 candidate**——
 * `promptFeedback.blockReason` 非空时（安全/策略拦截），官方响应只有反馈、没有候选。
 * 因此断言分三条：
 *  A. 200 + blockReason ⇒ 结构化 ModelCallError（status=200、retryable=false、带原因）；
 *  B. 200 + candidates 缺失/空/null 且无 blockReason ⇒ 形状非法（不得静默空成功）；
 *  C. 200 + 正常候选 / JSON 畸形 ⇒ 分别走既有解析路径与共享守卫。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { GeminiModel } from '../../src/kernel/adapters/model/geminiModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';

/** 一条最小请求（消息 + 空工具表）。 */
const request: ModelRequest = { messages: [{ role: 'user', content: 'hi' }], tools: [] };

/** 构造被测适配器（Key/基址显式给出，避免依赖真实环境变量）。 */
const createModel = (): GeminiModel =>
  new GeminiModel({ apiKey: 'k', baseUrl: 'http://model.test', model: 'gemini-test' });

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

/** 构造 JSON 响应（`body` 按 JSON.stringify 序列化）。 */
const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/** 断言错误是 2xx 不可重试的 ModelCallError，并返回它供进一步断言。 */
const expectMalformed = async (run: () => Promise<unknown>): Promise<ModelCallError> => {
  try {
    await run();
  } catch (error: unknown) {
    assert.ok(error instanceof ModelCallError, `应抛 ModelCallError，实际：${String(error)}`);
    assert.equal(error.status, 200);
    assert.equal(error.retryable, false);
    return error;
  }
  assert.fail('应抛 ModelCallError，但调用正常返回（静默空成功）');
};

test('Gemini：200 + promptFeedback.blockReason ⇒ 安全拦截结构化错误（不返回空成功）', async () => {
  await withFetch(
    () => jsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }),
    async () => {
      const error = await expectMalformed(() => createModel().generate(request));
      assert.match(error.message, /Gemini 响应被安全策略拦截: SAFETY/u);
      // 响应体摘要保留原始 JSON，便于归因。
      assert.match(error.responseBody ?? '', /SAFETY/u);
    },
  );
});

test('Gemini：200 + 空 candidates 且无 blockReason ⇒ malformed（不可信的空成功）', async () => {
  await withFetch(
    () => jsonResponse({ candidates: [] }),
    async () => {
      const error = await expectMalformed(() => createModel().generate(request));
      assert.match(error.message, /响应形状非法/u);
    },
  );
});

test('Gemini：200 + candidates 缺失/null 且无 blockReason ⇒ malformed', async () => {
  for (const body of [{}, { candidates: null }]) {
    await withFetch(
      () => jsonResponse(body),
      async () => {
        const error = await expectMalformed(() => createModel().generate(request));
        assert.match(error.message, /响应形状非法/u);
      },
    );
  }
});

test('Gemini：200 + 正常候选 ⇒ 既有 parseOutput 行为不变', async () => {
  await withFetch(
    () =>
      jsonResponse({
        candidates: [
          {
            content: { parts: [{ text: 'hello' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
      }),
    async () => {
      const output = await createModel().generate(request);
      assert.equal(output.text, 'hello');
      assert.equal(output.finishReason, 'stop');
      assert.deepEqual(output.usage, {
        promptTokens: 3,
        completionTokens: 2,
        totalTokens: 5,
      });
    },
  );
});

test('Gemini：200 + 非法 JSON ⇒ 共享形状守卫的结构化错误（不裸 SyntaxError）', async () => {
  await withFetch(
    () => new Response('{"candidates":', { status: 200 }),
    async () => {
      const error = await expectMalformed(() => createModel().generate(request));
      assert.match(error.message, /不是合法 JSON/u);
    },
  );
});
