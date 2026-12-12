/**
 * CR5（批次 I）模型适配器判据：
 *  - R3-U3：OpenAI 通路的空 `arguments` 按「无参数」窄化（不得判成解析失败）；
 *  - R4/p21-3：OpenAI 兼容 / Ollama 的 `tool_calls[]` 元素形状畸形归结构化错误（不抛裸 TypeError）；
 *  - R4/p21-4：非 2xx 错误体有界读取、2xx 超限中止必须 cancel 流；
 *  - R4/p21-5：`ResponsesModel.parseOutput` 不做整份 `JSON.stringify`，且保留端点原文；
 *  - R3-U7：响应体读取期超时与畸形响应分开归因（读取超时 = 504 可重试）；
 *  - R4/p21-2：取消路径保留已发生 usage；
 *  - R3-U8：Gemini/Ollama usage 缺侧按「未上报」处理（不伪造 0）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { GeminiWire } from '../../src/kernel/adapters/model/geminiWire.ts';
import { LlamaCppModel } from '../../src/kernel/adapters/model/llamaCppModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { ModelHttpErrors } from '../../src/kernel/adapters/model/modelHttpErrors.ts';
import { ModelResponseShape } from '../../src/kernel/adapters/model/modelResponseShape.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { ResponsesModel } from '../../src/kernel/adapters/model/responsesModel.ts';
import { RetryingModel } from '../../src/kernel/adapters/model/retryingModel.ts';
import { ToolArgumentParser } from '../../src/kernel/adapters/model/toolArgumentParser.ts';
import { CancelledModelCallError } from '../../src/kernel/adapters/model/cancelledModelCallError.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';

/** 一条最小请求。 */
const request: ModelRequest = { messages: [{ role: 'user', content: 'hi' }], tools: [] };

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
const openAiOf = (): OpenAiCompatibleModel =>
  new OpenAiCompatibleModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'openai-test' });

/** Ollama 适配器工厂。 */
const ollamaOf = (): LlamaCppModel =>
  new LlamaCppModel({ baseUrl: 'http://model.test', model: 'ollama-test' });

/** Responses 适配器工厂。 */
const responsesOf = (): ResponsesModel =>
  new ResponsesModel({ baseUrl: 'http://model.test', apiKey: 'k', model: 'responses-test' });

/** 断言拒绝值是指定形态的 ModelCallError。 */
const isModelFailure = (error: unknown): error is ModelCallError => error instanceof ModelCallError;

test('R3-U3：空/空白 arguments 按「无参数」窄化（不判解析失败）', () => {
  assert.deepEqual(ToolArgumentParser.parseDetailed(''), { arguments: {} });
  assert.deepEqual(ToolArgumentParser.parseDetailed('  \n '), { arguments: {} });
  assert.deepEqual(ToolArgumentParser.parseWireArguments(undefined), { arguments: {} });
  assert.deepEqual(ToolArgumentParser.parseWireArguments(''), { arguments: {} });
  assert.deepEqual(ToolArgumentParser.parseWireArguments({ a: 1 }), { arguments: { a: 1 } });
});

test('R3-U3：OpenAI 非流式空 arguments ⇒ 参数 {} 且无 parseError（无参工具不再被拒）', async () => {
  const body = {
    choices: [
      {
        message: {
          content: '',
          tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'todo_read', arguments: '' } }],
        },
      },
    ],
  };
  await withFetch(
    () => new Response(JSON.stringify(body), { status: 200 }),
    async () => {
      const output = await openAiOf().generate(request);
      assert.equal(output.toolCalls?.length, 1);
      assert.deepEqual(output.toolCalls?.[0]?.arguments, {});
      assert.equal(output.toolCalls?.[0]?.parseError, undefined, '空参数不是解析失败');
      assert.equal(output.toolCalls?.[0]?.name, 'todo_read');
    },
  );
});

test('R4/p21-3：OpenAI 非流式 tool_calls 缺 function ⇒ 结构化错误（不抛裸 TypeError）', async () => {
  const body = { choices: [{ message: { content: '', tool_calls: [{ id: 'a', type: 'function' }] } }] };
  await withFetch(
    () => new Response(JSON.stringify(body), { status: 200 }),
    async () => {
      await assert.rejects(
        () => openAiOf().generate(request),
        (error: unknown) => {
          assert.ok(isModelFailure(error), '必须是结构化 ModelCallError');
          assert.equal(error.status, 200);
          assert.equal(error.retryable, false);
          assert.match(error.message, /tool_calls|function/u);
          return true;
        },
      );
    },
  );
});

test('R4/p21-3：Ollama 非流式 tool_calls 缺 function ⇒ 结构化错误（不抛裸 TypeError）', async () => {
  const body = { message: { content: '', tool_calls: [{ type: 'function' }] } };
  await withFetch(
    () => new Response(JSON.stringify(body), { status: 200 }),
    async () => {
      await assert.rejects(
        () => ollamaOf().generate(request),
        (error: unknown) => {
          assert.ok(isModelFailure(error));
          assert.equal(error.status, 200);
          assert.match(error.message, /tool_calls|function/u);
          return true;
        },
      );
    },
  );
});

test('R4/p21-4：非 2xx 错误体有界读取（64KiB 后停并 cancel 流）', async () => {
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls > 200) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(32 * 1024).fill(65));
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = new Response(body, { status: 500 });
  const error = await ModelHttpErrors.from(response, '模型请求');
  // 64 KiB / 32 KiB ⇒ 至多 3 次 pull（末次 remaining=0 即返回），200 次说明整份读了。
  assert.ok(pulls <= 4, `错误体必须有界读取（实际 pull ${String(pulls)} 次）`);
  assert.equal(cancelled, true, '达到上限必须取消底层流（否则连接泄漏）');
  assert.ok(String(error.responseBody ?? '').length <= ModelResponseShape.MAX_BODY_CHARS);
});

test('R4/p21-4：2xx 超限中止同样 cancel 流（旧实现只 releaseLock）', async () => {
  let cancelled = false;
  let pulls = 0;
  const chunk = new Uint8Array(1024 * 1024); // 1 MiB/块
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    () =>
      ModelResponseShape.read(new Response(body, { status: 200 }), 'provider'),
    (error: unknown) => isModelFailure(error) && /超过上限/u.test(error.message),
  );
  assert.ok(pulls <= 40, `读到 32MiB 上限即停（实际 pull ${String(pulls)} 次）`);
  assert.equal(cancelled, true, '超限中止必须 cancel 流');
});

test('R3-U7：读取期空闲超时归因为 504 可重试错误；取消原样上抛；其余读取错误归畸形响应', async () => {
  /** 造一个「读到一半被中止/出错」的响应体。 */
  const brokenBodyOf = (error: Error): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":'));
        queueMicrotask(() => controller.error(error));
      },
    });

  const abortError = new Error('aborted');
  abortError.name = 'AbortError';
  // ① 空闲超时（由守卫报告）：可重试的 504，而不是「2xx 畸形响应」。
  await assert.rejects(
    () =>
      ModelResponseShape.read(
        new Response(brokenBodyOf(abortError), { status: 200 }),
        'provider',
        { timedOutOf: () => true },
      ),
    (error: unknown) => {
      assert.ok(isModelFailure(error));
      assert.equal(error.status, 504, '读取超时按 504 归因');
      assert.equal(error.retryable, true, '读取超时可重试');
      assert.match(error.message, /读取超时/u);
      return true;
    },
  );
  // ② 无超时证据的 AbortError = 调用方取消：原样上抛（取消不是形状失败）。
  await assert.rejects(
    () => ModelResponseShape.read(new Response(brokenBodyOf(abortError), { status: 200 }), 'provider'),
    (error: unknown) => {
      assert.equal(error instanceof ModelCallError, false, '取消必须保持原样（不伪装成 ModelCallError）');
      assert.equal((error as { name?: string }).name, 'AbortError');
      return true;
    },
  );
  // ③ 其它读取层错误：仍归「2xx 畸形/不可读」（不可重试）。
  await assert.rejects(
    () => ModelResponseShape.read(new Response(brokenBodyOf(new Error('socket reset')), { status: 200 }), 'provider'),
    (error: unknown) => {
      assert.ok(isModelFailure(error));
      assert.equal(error.status, 200);
      assert.equal(error.retryable, false);
      assert.match(error.message, /读取失败|响应形状非法/u);
      return true;
    },
  );
});

test('R4/p21-5：Responses 畸形响应摘要保留端点原文（不重新序列化），且无整份 stringify', async () => {
  const raw = '{"id":"resp_1","status":"completed","no_output_field":true}';
  await withFetch(
    () => new Response(raw, { status: 200 }),
    async () => {
      await assert.rejects(
        () => responsesOf().generate(request),
        (error: unknown) => {
          assert.ok(isModelFailure(error));
          assert.equal(error.responseBody, raw, 'responseBody 必须是端点真实字节');
          assert.match(error.message, /缺少必填数组字段 output/u);
          return true;
        },
      );
    },
  );
});

test('R4/p21-5：boundedSummary 有界（大响应不整份序列化）', () => {
  const huge = {
    output: Array.from({ length: 50 }, (_, index) => ({
      type: 'message',
      content: 'x'.repeat(1_000),
      index,
    })),
    text: 'y'.repeat(4_000),
  };
  const summary = ModelResponseShape.boundedSummary(huge);
  assert.ok(summary.length <= ModelResponseShape.MAX_BODY_CHARS, '摘要必须有界');
  assert.match(summary, /output\[50\]/u, '数组长度必须可读');
  assert.doesNotMatch(summary, /y{500}/u, '不再把正文整段序列化进摘要（标量也有界）');
});

test('R4/p21-2：取消路径不丢已发生 usage（重试层先合并再上抛取消）', async () => {
  const controller = new AbortController();
  const usage = { promptTokens: 11, completionTokens: 3, totalTokens: 14 };
  const inner: ModelPort = {
    name: 'cancel-inner',
    generate: async (): Promise<ModelOutput> => {
      controller.abort('user');
      throw new ModelCallError('流中断（已有 usage）', { retryable: false, usage });
    },
  };
  const retrying = new RetryingModel(inner, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1, jitter: 0 });
  await assert.rejects(
    () => retrying.generate({ ...request, signal: controller.signal }),
    (error: unknown) => {
      assert.ok(isModelFailure(error), '取消仍需携带用量（ModelCallError 载体）');
      assert.equal(error.usage?.promptTokens, 11, '已发生的 usage 必须保留');
      assert.equal((error as { name?: string }).name, 'CancelledError', '取消语义保留（熔断器不计失败）');
      assert.equal(RetryingModel.isRetryable(error), false, '取消不可重试');
      return true;
    },
  );
});

test('R4/p21-2：attach 对裸 AbortError 也保住用量（适配器侧单一出口）', () => {
  const abortError = new Error('aborted');
  abortError.name = 'AbortError';
  const controller = new AbortController();
  controller.abort('user');
  const attached = CancelledModelCallError.attach(abortError, controller.signal, {
    promptTokens: 5,
    completionTokens: 1,
    totalTokens: 6,
  });
  assert.ok(attached instanceof ModelCallError);
  assert.equal(attached.usage?.promptTokens, 5);
  assert.equal(attached.name, 'CancelledError');
  // 无用量时原样返回（行为不变）。
  assert.equal(CancelledModelCallError.attach(abortError, controller.signal, undefined), abortError);
});

test('R3-U8：Gemini usage 缺侧按「未上报」处理（不伪造 0）', () => {
  assert.equal(GeminiWire.usageOf({}), undefined);
  assert.equal(GeminiWire.usageOf({ promptTokenCount: 10 }), undefined, '缺 candidates/thoughts/total 侧不记 0');
  assert.equal(GeminiWire.usageOf({ candidatesTokenCount: 5 }), undefined, '缺 prompt 侧不记 0');
  assert.deepEqual(GeminiWire.usageOf({ promptTokenCount: 10, candidatesTokenCount: 5 }), {
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
  });
  // total 可反推输出量（算术推导而非造假）。
  assert.deepEqual(GeminiWire.usageOf({ promptTokenCount: 10, totalTokenCount: 15 }), {
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
  });
  assert.equal(GeminiWire.usageOf({ promptTokenCount: 10, totalTokenCount: 4 }), undefined, 'total 反推为负 ⇒ 不可用');
});

test('R3-U8：Ollama usage 缺侧按「未上报」处理（不伪造 0）', async () => {
  await withFetch(
    () => new Response(JSON.stringify({ message: { content: 'hi' }, prompt_eval_count: 7 }), { status: 200 }),
    async () => {
      const output = await ollamaOf().generate(request);
      assert.equal(output.usage, undefined, '只有 prompt 侧 ⇒ 整条未上报');
    },
  );
  await withFetch(
    () =>
      new Response(
        JSON.stringify({ message: { content: 'hi' }, prompt_eval_count: 7, eval_count: 2 }),
        { status: 200 },
      ),
    async () => {
      const output = await ollamaOf().generate(request);
      assert.deepEqual(output.usage, { promptTokens: 7, completionTokens: 2, totalTokens: 9 });
    },
  );
});
