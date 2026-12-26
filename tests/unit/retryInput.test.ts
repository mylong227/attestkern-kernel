/**
 * 基元入参 fail-closed（M53 核心正确性收敛）：Retry / JsonlBoundedLog / CircuitBreaker。
 * 输入校验缺失家族的判据——「非法上限必须构造期拒绝，而不是静默降级」。
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';

import { Retry } from '../../src/kernel/util/concurrency/retry.ts';
import { JsonlBoundedLog } from '../../src/kernel/adapters/memory/jsonlBoundedLog.ts';
import { CircuitBreaker } from '../../src/kernel/util/concurrency/circuitBreaker.ts';

test('默认退避即使延迟为零也先让出当前任务', async () => {
  const order: string[] = [];
  const delay = Retry.defaultSleep(0).then(() => order.push('timer'));
  await Promise.resolve();
  order.push('microtask');
  await delay;
  assert.deepEqual(order, ['microtask', 'timer']);
});

test('Retry.withRetry：非法入参 RangeError 拒绝（此前 maxAttempts:0 抛 undefined）', async () => {
  let executed = false;
  await assert.rejects(
    () =>
      Retry.withRetry(async () => {
        executed = true;
        return 1;
      }, { maxAttempts: 0 }),
    (error: unknown) => error instanceof RangeError,
  );
  assert.equal(executed, false, 'fn must never run with invalid options');
  await assert.rejects(
    () => Retry.withRetry(async () => 1, { maxAttempts: Number.NaN }),
    (error: unknown) => error instanceof RangeError,
  );
  await assert.rejects(
    () => Retry.withRetry(async () => 1, { factor: 0 }),
    (error: unknown) => error instanceof RangeError,
  );
  // 合法入参正常工作。
  assert.equal(await Retry.withRetry(async () => 42, { maxAttempts: 1 }), 42);
});

test('JsonlBoundedLog：maxEntries 必须 ≥1 整数（0 会经 slice(-0) 变无界）', () => {
  assert.throws(
    () => new JsonlBoundedLog(join('x', 'y.jsonl'), 0, (_v): _v is never => false),
    (error: unknown) => error instanceof RangeError,
  );
  assert.throws(
    () => new JsonlBoundedLog(join('x', 'y.jsonl'), 1.5, (_v): _v is never => false),
    (error: unknown) => error instanceof RangeError,
  );
});

test('熔断器只计算本次半开窗口的成功探针，前一轮迟到结果不会提前关闭', async () => {
  let now = 0;
  const breaker = new CircuitBreaker('probe', {
    failureThreshold: 1, openMs: 10, halfOpenMaxProbes: 2, now: () => now,
  });
  breaker.recordFailure();
  now = 11;
  const pending = Promise.withResolvers<number>();
  const previous = breaker.execute(() => pending.promise);
  await assert.rejects(breaker.execute(async () => { throw new Error('offline'); }), /offline/);
  now = 22;
  assert.equal(breaker.currentState, 'half-open');
  pending.resolve(1);
  assert.equal(await previous, 1);
  await breaker.execute(async () => 2);
  assert.equal(breaker.currentState, 'half-open');
  await breaker.execute(async () => 3);
  assert.equal(breaker.currentState, 'closed');
});

test('CircuitBreaker：半开多探针竞态——迟到的成功不再直转 closed', () => {
  let clock = 0;
  const breaker = new CircuitBreaker('probe', {
    failureThreshold: 1,
    openMs: 60_000,
    halfOpenMaxProbes: 2,
    now: () => clock,
  });
  breaker.recordFailure();
  assert.equal(breaker.allowRequest(), false, 'open after threshold failure');
  // 推进到冷却结束 ⇒ 半开放行两个探测。
  clock = 60_001;
  assert.equal(breaker.allowRequest(), true, 'half-open probe A');
  assert.equal(breaker.allowRequest(), true, 'half-open probe B');
  // A 失败 ⇒ 重新开路；B 的迟到成功不得把熔断器直转 closed。
  breaker.recordFailure();
  breaker.recordSuccess();
  assert.equal(breaker.allowRequest(), false, 'late probe success must not close the breaker');
});

test('两个重试实例分别使用自己的等待器和抖动源', async () => {
  const run = async (random: number): Promise<number[]> => {
    const delays: number[] = [];
    const retry = new Retry(async (ms) => { delays.push(ms); }, () => random);
    let attempts = 0;
    await retry.withRetry(async () => {
      if (++attempts === 1) throw new RangeError('retry');
    }, { maxAttempts: 2, baseDelayMs: 100 });
    return delays;
  };
  assert.deepEqual(await Promise.all([run(0.25), run(0.75)]), [[25], [75]]);
});
