// M19-f 测试债收口：主循环三类安全关键件的专属回归网——
//   1. LoopGuard 检测器（exact-repeat / cycle / redundant-result / wall-clock 软硬两段）；
//   2. ToolScheduler（读批并行 + model-order 结果 + 写屏障独占）；
//   3. RetryingModel（可重试分类 / 退避后成功 / 不可重试快速失败 / 取消穿透）。
// 此前这三者的行为只有「间接被别的用例路过」，没有任何定向断言——本文件补齐。
import { test } from 'vitest';
import assert from 'node:assert/strict';

import { LoopGuard } from '../../src/kernel/core/loop/loopGuard.ts';
import { ToolScheduler } from '../../src/kernel/core/loop/toolScheduler.ts';
import { RetryingModel } from '../../src/kernel/adapters/model/retryingModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import type { LoopObservation } from '../../src/kernel/core/loop/loopGuard.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ModelOutput, ModelRequest, StreamCallbacks } from '../../src/contracts/ports/model/model.ts';

const obs = (name: string, args: Record<string, unknown> = {}): LoopObservation => ({
  toolCalls: [{ name, arguments: args }],
});

const withResults = (
  o: LoopObservation,
  results: readonly { name: string; ok: boolean; output: string }[],
): LoopObservation => ({ ...o, results });

const call = (id: string, name: string): ToolCall =>
  ({ id, name, arguments: {} }) as unknown as ToolCall;

// ─────────────────────────────────────────────────────────────────────────────
// 1. LoopGuard 检测器
// ─────────────────────────────────────────────────────────────────────────────

test('loopGuard.exact-repeat：同签名连发先 nudge，连续两轮违规升级 abort', () => {
  const guard = new LoopGuard({
    maxExactRepeats: 3,
    cycleWindow: 0,
    maxRedundantResults: 0,
    editChecks: false,
  });
  const same = obs('read_file', { path: 'a.txt' });
  assert.equal(guard.observe(same).kind, 'allow', '第 1 次放行');
  assert.equal(guard.observe(same).kind, 'allow', '第 2 次放行');
  assert.equal(guard.observe(same).kind, 'nudge', '第 3 次（达上限）先劝');
  assert.equal(guard.observe(same).kind, 'abort', '连续第 2 轮违规熔断');
});

test('loopGuard.exact-repeat：健康步清零连败计数——劝告后改道即可复位', () => {
  const guard = new LoopGuard({
    maxExactRepeats: 2,
    cycleWindow: 0,
    maxRedundantResults: 0,
    editChecks: false,
  });
  const same = obs('read_file', { path: 'a.txt' });
  void guard.observe(same);
  assert.equal(guard.observe(same).kind, 'nudge', '第 2 次达上限（上限 2）先劝');
  assert.equal(guard.observe(obs('read_file', { path: 'b.txt' })).kind, 'allow', '换参即健康');
  assert.equal(guard.observe(same).kind, 'allow', '计数已复位，重新起算');
});

test('loopGuard.cycle：A→B 短周期被检出（exact-repeat 看不见的不连续循环）', () => {
  const guard = new LoopGuard({
    maxExactRepeats: 0,
    cycleWindow: 8,
    maxCyclePeriod: 4,
    maxRedundantResults: 0,
    editChecks: false,
  });
  const a = obs('read_file', { path: 'a' });
  const b = obs('read_file', { path: 'b' });
  void guard.observe(a);
  void guard.observe(b);
  void guard.observe(a);
  const decision = guard.observe(b);
  assert.equal(decision.kind, 'nudge', 'A→B→A→B 构成周期 2 循环');
  assert.equal(decision.kind === 'nudge' ? decision.violation : '', 'cycle');
});

test('loopGuard.redundant-result：同内容反复取回被检出；失败结果不参与判定', () => {
  const guard = new LoopGuard({
    maxExactRepeats: 0,
    cycleWindow: 0,
    maxRedundantResults: 3,
    editChecks: false,
  });
  // 结果须 ≥64 字符才参与冗余判定（短结果的重复是常态，如 ok/空列表）。
  const longOutput = 'x'.repeat(80);
  const same = (ok: boolean) =>
    withResults(obs('read_file'), [{ name: 'read_file', ok, output: longOutput }]);
  void guard.observe(same(true));
  void guard.observe(same(true));
  const third = guard.observe(same(true));
  assert.equal(third.kind, 'nudge', '同一份内容第 3 次取回即冗余');

  const failedOnly = new LoopGuard({
    maxExactRepeats: 0,
    cycleWindow: 0,
    maxRedundantResults: 2,
    editChecks: false,
  });
  for (let i = 0; i < 6; i += 1) {
    void failedOnly.observe(withResults(obs('read_file'), [{ name: 'read_file', ok: false, output: 'same' }]));
  }
  assert.equal(
    failedOnly.observe(withResults(obs('read_file'), [{ name: 'read_file', ok: false, output: 'same' }]))
      .kind,
    'allow',
    '失败重试是合法行为，失败结果绝不参与冗余判定',
  );
});

test('loopGuard.wall-clock：软时限只劝收尾（不升级不计数），硬时限直接熔断', () => {
  const guard = new LoopGuard({
    maxDurationMs: 1_000,
    softDeadlineMs: 500,
    maxExactRepeats: 0,
    cycleWindow: 0,
    maxRedundantResults: 0,
    editChecks: false,
  });
  assert.equal(guard.observe({ toolCalls: [], ts: 0 }).kind, 'allow');
  assert.equal(guard.observe({ toolCalls: [], ts: 600 }).kind, 'nudge', '软时限劝收尾');
  assert.equal(guard.observe({ toolCalls: [], ts: 700 }).kind, 'nudge', '软提醒连续不升级为熔断');
  assert.equal(guard.observe({ toolCalls: [], ts: 1_500 }).kind, 'abort', '硬时限直接熔断');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. ToolScheduler
// ─────────────────────────────────────────────────────────────────────────────

test('toolScheduler：读批真并行、结果保持 model-order、写类屏障独占', async () => {
  const scheduler = new ToolScheduler({
    parallelCapable: (name) => name.startsWith('read'),
    maxParallel: 8,
  });
  const calls = [call('1', 'read_a'), call('2', 'read_b'), call('3', 'write_x'), call('4', 'read_c')];
  let inFlight = 0;
  let maxReadConcurrency = 0;
  let writeRanAlone = true;
  const results = await scheduler.run(calls, async (c: ToolCall): Promise<ToolResult> => {
    inFlight += 1;
    if (c.name.startsWith('read')) {
      maxReadConcurrency = Math.max(maxReadConcurrency, inFlight);
    } else if (inFlight > 1) {
      writeRanAlone = false;
    }
    // 读 a 慢、读 b 快：完成序必为 b→a，结果序必须仍是 1→2。
    await new Promise((r) => setTimeout(r, c.id === '1' ? 40 : c.id === '2' ? 5 : 15));
    inFlight -= 1;
    return { callId: c.id, ok: true, output: c.id };
  });
  assert.deepEqual(
    results.map((r) => r.call.id),
    ['1', '2', '3', '4'],
    '结果必须按模型调用序落盘（m6-replay-deterministic）',
  );
  assert.ok(maxReadConcurrency >= 2, '读类应当并行（否则退化为串行假并行）');
  assert.ok(writeRanAlone, '写类必须独占执行（屏障语义）');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. RetryingModel
// ─────────────────────────────────────────────────────────────────────────────

const noopDelay = async () => undefined;

test('retryingModel：可重试错误退避后成功；不可重试错误一次即抛', async () => {
  let attempts = 0;
  const flaky = {
    name: 'flaky',
    generate: async (): Promise<ModelOutput> => {
      attempts += 1;
      if (attempts < 3) {
        throw new ModelCallError('rate limited', { status: 429, retryable: true });
      }
      return { text: 'ok' };
    },
  };
  const retrying = new RetryingModel(flaky, { maxAttempts: 5, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay);
  const out = await retrying.generate({ messages: [] } as unknown as ModelRequest);
  assert.equal(out.text, 'ok');
  assert.equal(attempts, 3);

  const fatal = {
    name: 'fatal',
    generate: async (): Promise<ModelOutput> => {
      throw new ModelCallError('bad request', { status: 400, retryable: false });
    },
  };
  const noRetry = new RetryingModel(fatal, { maxAttempts: 5, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay);
  await assert.rejects(
    noRetry.generate({ messages: [] } as unknown as ModelRequest),
    /bad request/,
    '不可重试错误必须原样上抛（fail-closed）',
  );
});

test('retryingModel：尝试耗尽上抛最后一个错误；退避等待期间取消立即穿透', async () => {
  const always = {
    name: 'always',
    generate: async (): Promise<ModelOutput> => {
      throw new ModelCallError('still 429', { status: 429, retryable: true });
    },
  };
  const exhausted = new RetryingModel(always, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay);
  await assert.rejects(
    exhausted.generate({ messages: [] } as unknown as ModelRequest),
    /still 429/,
    '耗尽后上抛最后的可重试错误（交由步级恢复兜底）',
  );

  const flaky = {
    name: 'flaky-429',
    generate: async (): Promise<ModelOutput> => {
      throw new ModelCallError('rate limited', { status: 429, retryable: true });
    },
  };
  // 退避策略 60s，但注入的 delay 20ms 后即抛 CancelledError——模拟「等待退避期间用户取消」：
  // 旧实现退避等待不可取消，会睡满整个退避窗口（审计 D10）。
  const abortable = new RetryingModel(
    flaky,
    { maxAttempts: 3, baseDelayMs: 60_000, maxDelayMs: 60_000, jitter: 0 },
    () => new Promise<never>((_, reject) => setTimeout(() => reject(new CancelledError('user')), 20)),
  );
  await assert.rejects(
    abortable.generate({ messages: [] } as unknown as ModelRequest),
    (err: unknown) => err instanceof CancelledError || (err as { name?: string }).name === 'CancelledError',
    '退避等待期间取消必须立即穿透，不得睡满退避窗口',
  );
});

test('retryingModel.stream：已投递增量后断流不整条重放（冻结为不可重试）', async () => {
  let attempts = 0;
  const chunks: string[] = [];
  const partial = {
    name: 'partial-stream',
    generate: async (): Promise<ModelOutput> => ({ text: 'unused' }),
    stream: async (_request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> => {
      attempts += 1;
      callbacks.onText('half');
      throw new Error('terminated');
    },
  };
  const retrying = new RetryingModel(partial, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay);
  await assert.rejects(
    () => retrying.stream?.({ messages: [] } as unknown as ModelRequest, { onText: (text) => chunks.push(text) }) ?? Promise.resolve({} as ModelOutput),
    (err: unknown) => err instanceof ModelCallError && err.retryable === false,
    '已投递增量后的断流必须冻结为不可重试',
  );
  assert.equal(attempts, 1, '不得整条重放（重复计费 + 重复文本）');
  assert.deepEqual(chunks, ['half']);
});

test('retryingModel.stream：未投递增量时仍按可重试策略重放', async () => {
  let attempts = 0;
  const flaky = {
    name: 'flaky-stream',
    generate: async (): Promise<ModelOutput> => ({ text: 'unused' }),
    stream: async (): Promise<ModelOutput> => {
      attempts += 1;
      if (attempts < 2) throw new ModelCallError('503', { status: 503, retryable: true });
      return { text: 'ok' };
    },
  };
  const retrying = new RetryingModel(flaky, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: 0 }, noopDelay);
  const output = await retrying.stream?.({ messages: [] } as unknown as ModelRequest, { onText: () => undefined });
  assert.equal(attempts, 2);
  assert.equal(output?.text, 'ok');
});

test('retryingModel.isRetryable：分类表——网络/限流可重试，普通错误与显式不可重试不重试', () => {
  assert.equal(RetryingModel.isRetryable(new ModelCallError('429', { status: 429, retryable: true })), true);
  assert.equal(
    RetryingModel.isRetryable(new ModelCallError('bad', { status: 400, retryable: false })),
    false,
    '显式 retryable:false 一票否决',
  );
  assert.equal(RetryingModel.isRetryable(new Error('ECONNRESET: connection reset')), true, '网络抖动按消息识别');
  assert.equal(RetryingModel.isRetryable(new Error('随便什么业务错误')), false, '未知错误不盲目重试');
});

test('m9-polish-deep-args-guard：1,800+ 层嵌套参数不再让守卫抛 RangeError', () => {
  let nested: Record<string, unknown> = { leaf: 'x' };
  for (let index = 0; index < 2_000; index += 1) {
    nested = { child: nested, index };
  }
  let fingerprint = '';
  assert.doesNotThrow(() => {
    fingerprint = LoopGuard.canonicalArgs({ deep: nested });
  }, '嵌套工具参数不得让 LoopGuard 抛 RangeError（会把整轮打成失败）');
  assert.equal(typeof fingerprint, 'string');
  assert.match(fingerprint, /depth-limited/, '超过上限的层应被收敛为稳定占位符');
});
