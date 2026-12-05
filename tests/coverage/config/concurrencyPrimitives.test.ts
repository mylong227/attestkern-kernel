/**
 * 域 B 覆盖补测：`util/concurrency` 的三个核心原语。
 *
 * - `ConcurrencyLimiter`：槽位闸门——构造期 fail-closed（0/负/NaN 不是「跑得慢」，是**永不 settle**）；
 * - `PendingRequests`：在途请求表——任何被登记的处理器必须**恰好一次**收尾（命中/超时/一次性收尾）；
 * - `CircuitBreaker`：三态熔断——迟到结果按**探测代次**作废，取消不算失败但必须归还探测名额。
 *
 * 全部用注入时钟 / 注入定时器式断言，不依赖真实等待（除 pending 的短超时）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CircuitOpenError } from '../../../src/contracts/errors/circuitOpenError.ts';
import { CircuitBreaker } from '../../../src/kernel/util/concurrency/circuitBreaker.ts';
import { ConcurrencyLimiter } from '../../../src/kernel/util/concurrency/concurrencyLimiter.ts';
import { PendingRequests } from '../../../src/kernel/util/concurrency/pendingRequests.ts';

/** 让出事件循环一次（配合短超时/微任务）。 */
const tick = (ms = 0): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

// ---------------------------------------------------------------------------
// ConcurrencyLimiter
// ---------------------------------------------------------------------------

test('ConcurrencyLimiter：非法上限在构造期 fail-closed（否则 acquire 永不 settle）', () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => new ConcurrencyLimiter(bad), RangeError);
  }
  assert.throws(
    () => ConcurrencyLimiter.requireConcurrencyLimit('4', 'maxConcurrency'),
    (error: unknown) => {
      assert.ok(error instanceof RangeError);
      assert.ok(error.message.includes('maxConcurrency=4'), '报错必须点名是哪个参数');
      return true;
    },
  );
  assert.equal(ConcurrencyLimiter.requireConcurrencyLimit(2.7), 2, '向下取整归一');
});

test('ConcurrencyLimiter：达上限后挂起，释放时把槽位直接移交等待者（FIFO、活跃数不越界）', async () => {
  const limiter = new ConcurrencyLimiter(1);
  assert.equal(limiter.limitOf(), 1);
  await limiter.acquire();
  assert.equal(limiter.activeCount(), 1);

  const order: number[] = [];
  const waiters = [0, 1, 2].map((index) =>
    limiter.run(async () => {
      order.push(index);
      await tick();
      return index;
    }),
  );
  await tick(5);
  assert.equal(limiter.activeCount(), 1, '挂起期间活跃数不得超过上限');

  limiter.release();
  const results = await Promise.all(waiters);
  assert.deepEqual(results, [0, 1, 2]);
  assert.deepEqual(order, [0, 1, 2], '等待者按 FIFO 依次获得槽位');
  assert.equal(limiter.activeCount(), 0);
});

test('ConcurrencyLimiter：run 在任务抛错时仍释放槽位（异常不泄漏并发名额）', async () => {
  const limiter = new ConcurrencyLimiter(1);
  await assert.rejects(
    limiter.run(async () => {
      throw new Error('boom');
    }),
    /boom/u,
  );
  assert.equal(limiter.activeCount(), 0);
  await limiter.run(async () => undefined);
  assert.equal(limiter.activeCount(), 0);
});

test('ConcurrencyLimiter：大量等待者下队列被压缩且顺序不变（游标摊还路径）', async () => {
  const limiter = new ConcurrencyLimiter(1);
  await limiter.acquire();
  const seen: number[] = [];
  const jobs = Array.from({ length: 12 }, (_, index) =>
    limiter.run(async () => {
      seen.push(index);
    }),
  );
  await tick(5);
  limiter.release();
  await Promise.all(jobs);
  assert.deepEqual(seen, Array.from({ length: 12 }, (_, index) => index));
});

// ---------------------------------------------------------------------------
// PendingRequests
// ---------------------------------------------------------------------------

test('PendingRequests：登记 → 命中兑现一次；重复响应不再兑现', () => {
  const pending = new PendingRequests<number, string>();
  const got: string[] = [];
  pending.register(1, { resolve: (value) => got.push(value) });
  assert.equal(pending.size(), 1);

  assert.equal(pending.settle(1, 'ok'), true);
  assert.equal(pending.settle(1, 'again'), false, '重复响应必须幂等（不二次兑现）');
  assert.deepEqual(got, ['ok']);
  assert.equal(pending.size(), 0);
});

test('PendingRequests：take / fail / 无 reject 通道的 fail 都有明确返回', () => {
  const pending = new PendingRequests<string, number>();
  assert.equal(pending.take('none'), undefined);

  const handlers = { resolve: () => undefined };
  pending.register('a', handlers);
  assert.equal(pending.take('a'), handlers);

  const errors: Error[] = [];
  pending.register('b', { resolve: () => undefined, reject: (error) => errors.push(error) });
  assert.equal(pending.fail('b', new Error('disconnected')), true);
  assert.equal(errors.length, 1);
  assert.equal(pending.fail('unknown', new Error('x')), false);

  pending.register('c', { resolve: () => undefined });
  assert.equal(pending.fail('c', new Error('no-channel')), true, '无 reject 通道时只移出，不抛错');
  assert.equal(pending.size(), 0);
});

test('PendingRequests：failAll / settleAll 一次性收尾全部在途请求', () => {
  const pending = new PendingRequests<number, string>();
  const errors: string[] = [];
  pending.register(1, { resolve: () => undefined, reject: (error) => errors.push(error.message) });
  pending.register(2, { resolve: () => undefined, reject: (error) => errors.push(error.message) });
  assert.equal(pending.failAll(new Error('transport closed')), 2);
  assert.deepEqual(errors, ['transport closed', 'transport closed']);
  assert.equal(pending.size(), 0);

  const values: string[] = [];
  pending.register(3, { resolve: (value) => values.push(value) });
  assert.equal(pending.settleAll('deny'), 1);
  assert.deepEqual(values, ['deny']);
});

test('PendingRequests：超时按调用方给的语义收尾（这里按 reject），且不二次兑现', async () => {
  const pending = new PendingRequests<number, string>();
  const errors: string[] = [];
  pending.register(
    7,
    { resolve: () => undefined, reject: (error) => errors.push(error.message) },
    {
      ms: 5,
      onTimeout: (handlers) => handlers.reject?.(new Error('timeout')),
    },
  );
  await tick(20);
  assert.deepEqual(errors, ['timeout']);
  assert.equal(pending.size(), 0);
  assert.equal(pending.settle(7, 'late'), false, '超时后迟到的响应不得再兑现');
});

test('PendingRequests：同一 key 重复登记先清旧定时器（旧超时不得收尾新请求）', async () => {
  const pending = new PendingRequests<number, string>();
  const oldErrors: string[] = [];
  const values: string[] = [];
  pending.register(
    1,
    { resolve: () => undefined, reject: (error) => oldErrors.push(error.message) },
    { ms: 5, onTimeout: (handlers) => handlers.reject?.(new Error('old-timeout')) },
  );
  pending.register(1, { resolve: (value) => values.push(value) });
  await tick(20);
  assert.deepEqual(oldErrors, [], '旧条目的超时配置不得作用到新条目');
  assert.equal(pending.settle(1, 'fresh'), true);
  assert.deepEqual(values, ['fresh']);
});

test('PendingRequests：take 清掉定时器（不会「已兑现又超时」双兑现）', async () => {
  const pending = new PendingRequests<number, string>();
  let timeouts = 0;
  pending.register(1, { resolve: () => undefined }, {
    ms: 5,
    onTimeout: () => {
      timeouts += 1;
    },
  });
  assert.notEqual(pending.take(1), undefined);
  await tick(20);
  assert.equal(timeouts, 0);
});

// ---------------------------------------------------------------------------
// CircuitBreaker
// ---------------------------------------------------------------------------

test('CircuitBreaker：连续失败达阈值即开路，冷却期内一律快速拒绝', async () => {
  let now = 1_000;
  const transitions: string[] = [];
  const breaker = new CircuitBreaker('model', {
    failureThreshold: 2,
    openMs: 100,
    now: () => now,
    onStateChange: (from, to) => transitions.push(`${from}->${to}`),
  });
  assert.equal(breaker.currentState, 'closed');
  assert.equal(breaker.allowRequest(), true);

  breaker.recordFailure();
  assert.equal(breaker.currentState, 'closed', '未达阈值不跳闸');
  breaker.recordFailure();
  assert.equal(breaker.currentState, 'open');
  assert.equal(breaker.allowRequest(), false);
  assert.deepEqual(transitions, ['closed->open']);

  await assert.rejects(breaker.execute(async () => 'never'), (error: unknown) => {
    assert.ok(error instanceof CircuitOpenError);
    assert.equal(error.breaker, 'model');
    assert.equal(error.retryAfterMs, 100);
    return true;
  });
});

test('CircuitBreaker：冷却到期转半开，只放行一个探测；探测成功即闭合', async () => {
  let now = 0;
  const breaker = new CircuitBreaker('dep', { failureThreshold: 1, openMs: 50, now: () => now });
  breaker.recordFailure();
  assert.equal(breaker.currentState, 'open');

  now = 50;
  assert.equal(breaker.currentState, 'half-open');
  assert.equal(breaker.allowRequest(), true, '放行探测');
  assert.equal(breaker.allowRequest(), false, '探测名额默认只有 1 个');

  breaker.recordSuccess();
  assert.equal(breaker.currentState, 'closed');
  assert.equal(breaker.snapshot().failures, 0);

  await breaker.execute(async () => 'ok');
  assert.equal(breaker.snapshot().state, 'closed');
});

test('CircuitBreaker：半开探测失败立即重新开路，并推进探测代次', async () => {
  let now = 0;
  const breaker = new CircuitBreaker('dep', { failureThreshold: 1, openMs: 10, now: () => now });
  breaker.recordFailure();
  now = 10;
  assert.equal(breaker.currentState, 'half-open');
  breaker.recordFailure();
  assert.equal(breaker.currentState, 'open');

  // 迟到的成功（属于已作废的上一代）不得把开路态直接闭合
  breaker.recordSuccess();
  assert.equal(breaker.currentState, 'open');
});

test('CircuitBreaker：迟到探测结果按代次作废（冷却窗口内完成的旧探测不算新代成功）', async () => {
  let now = 0;
  const breaker = new CircuitBreaker('slow', {
    failureThreshold: 1,
    openMs: 10,
    halfOpenMaxProbes: 1,
    now: () => now,
  });
  breaker.recordFailure();
  now = 10;
  const snapshot = breaker.snapshot();
  assert.equal(snapshot.state, 'half-open');
  assert.equal(snapshot.halfOpenSuccesses, 0);

  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = breaker.execute(async () => {
    await gate;
    return 'late';
  });
  await tick(2);
  breaker.recordFailure();
  now = 20;
  assert.equal(breaker.currentState, 'half-open');
  release();
  assert.equal(await running, 'late');
  assert.equal(
    breaker.snapshot().state,
    'half-open',
    '上一代的迟到成功不得让新代「零真探测即闭合」',
  );
});

test('CircuitBreaker：取消不算下游故障，但半开探测名额必须归还（活性）', async () => {
  let now = 0;
  const breaker = new CircuitBreaker('dep', { failureThreshold: 1, openMs: 10, now: () => now });
  const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' });

  await assert.rejects(
    breaker.execute(async () => {
      throw aborted;
    }),
    /aborted/u,
  );
  assert.equal(breaker.snapshot().failures, 0, '取消不计入连续失败');

  breaker.recordFailure();
  now = 10;
  assert.equal(breaker.currentState, 'half-open');
  await assert.rejects(
    breaker.execute(async () => {
      throw aborted;
    }),
    /aborted/u,
  );
  assert.equal(breaker.currentState, 'half-open', '取消不重新开路');
  assert.equal(breaker.allowRequest(), true, '探测名额已归还（否则该依赖被永久拒绝）');
});

test('CircuitBreaker：reset 清空全部计数并回到 closed', () => {
  let now = 0;
  const breaker = new CircuitBreaker('dep', { failureThreshold: 1, now: () => now });
  breaker.recordFailure();
  assert.equal(breaker.currentState, 'open');
  breaker.reset();
  const snapshot = breaker.snapshot();
  assert.equal(snapshot.state, 'closed');
  assert.equal(snapshot.failures, 0);
  assert.equal(snapshot.openedAt, undefined);
  assert.equal(snapshot.halfOpenInFlight, 0);
});

test('CircuitBreaker：closed 下成功清零连续失败计数', () => {
  let now = 0;
  const breaker = new CircuitBreaker('dep', { failureThreshold: 3, now: () => now });
  breaker.recordFailure();
  breaker.recordFailure();
  breaker.recordSuccess();
  breaker.recordFailure();
  breaker.recordFailure();
  assert.equal(breaker.currentState, 'closed', '成功已清零，两次新失败不够阈值');
  assert.equal(breaker.snapshot().failures, 2);
});

test('CircuitBreaker：默认参数（阈值 5 / 冷却 30s / 半开 1 个探测）', async () => {
  const breaker = new CircuitBreaker('defaults');
  for (let i = 0; i < 5; i += 1) breaker.recordFailure();
  assert.equal(breaker.currentState, 'open');
  await assert.rejects(breaker.execute(async () => undefined), (error: unknown) => {
    assert.ok(error instanceof CircuitOpenError);
    assert.ok(error.retryAfterMs <= 30_000 && error.retryAfterMs > 0);
    return true;
  });
});

test('CircuitBreaker：开路态下的重复记账被忽略（不掉计数、不重复跳变）', () => {
  const breaker = new CircuitBreaker('dep', { failureThreshold: 1 });
  breaker.recordFailure();
  const opened = breaker.snapshot();
  breaker.recordFailure();
  breaker.recordFailure();
  const again = breaker.snapshot();
  assert.equal(again.openedAt, opened.openedAt, '开路期间重复失败不得重置冷却起点');
  assert.equal(again.state, 'open');
});

test('CircuitBreaker.execute：真实失败计入连续失败；非 Error 抛出也按失败处理', async () => {
  const breaker = new CircuitBreaker('dep', { failureThreshold: 2 });
  await assert.rejects(
    breaker.execute(async () => {
      throw new Error('upstream 500');
    }),
    /upstream 500/u,
  );
  assert.equal(breaker.snapshot().failures, 1, '真实故障必须计入');

  await assert.rejects(
    breaker.execute(async () => {
      throw 'string-thrown';
    }),
  );
  assert.equal(breaker.snapshot().state, 'open', '非 Error 抛出不是取消，按失败处理');
});

test('CircuitBreaker.reset：已是 closed 时重置不触发状态回调（不做无意义跳变）', () => {
  const transitions: string[] = [];
  const breaker = new CircuitBreaker('dep', {
    onStateChange: (from, to) => transitions.push(`${from}->${to}`),
  });
  breaker.reset();
  assert.deepEqual(transitions, []);
  assert.equal(breaker.snapshot().state, 'closed');
});
