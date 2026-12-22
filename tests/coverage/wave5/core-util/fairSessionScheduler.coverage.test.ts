/**
 * 覆盖补测：`src/kernel/util/concurrency/fairSessionScheduler.ts`。
 *
 * 既有用例钉了 SFQ 的公平性；本文件补**边界与失败面**：非法并发上限、单会话/全局队列上限、
 * 取消与排队超时、空 sessionId 归一、权重钳制（NaN / 过小 / 过大）、共享实例的淘汰与清理，
 * 以及任务体抛非 Error 值时的包装。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { FairSessionScheduler } from '../../../../src/kernel/util/concurrency/fairSessionScheduler.ts';
import { FairSessionSchedulerPool } from '../../../../src/kernel/util/concurrency/fairSessionSchedulerPool.ts';
import { LockError } from '../../../../src/kernel/util/concurrency/lockError.ts';

/** 一个可手动结算的任务（用于把槽位/队列保持在确定状态）。 */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

/** 造一个可手动结算的 promise。 */
const deferred = <T>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolveInner, rejectInner) => {
    resolve = resolveInner;
    reject = rejectInner;
  });
  return { promise, resolve, reject };
};

/** 断言拒绝是带指定 code 的 LockError。 */
const rejectsWithCode = async (promise: Promise<unknown>, code: LockError['code']): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => error instanceof LockError && error.code === code);
};

test('构造：非法并发上限（NaN / 0 / 负数）⇒ RangeError', () => {
  assert.throws(() => new FairSessionScheduler({ limit: Number.NaN }), RangeError);
  assert.throws(() => new FairSessionScheduler({ limit: 0 }), RangeError);
  assert.throws(() => new FairSessionScheduler({ limit: -3 }), RangeError);
});

test('构造：limit 向下取整；队列上限非法值夹到 1', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1.9, maxQueuePerSession: 0, maxQueueTotal: -1 });
  const first = scheduler.run('s', async () => 'ok');
  assert.equal(await first, 'ok');
  assert.equal(scheduler.stats().limit, 1);
});

test('run：任务在并发上限内执行，stats 如实记账并在结算后回落', async () => {
  const scheduler = new FairSessionScheduler({ limit: 2 });
  const gate = deferred<void>();
  const running = scheduler.run('s1', async () => {
    await gate.promise;
    return 'done';
  });
  const stats = scheduler.stats();
  assert.equal(stats.active, 1);
  assert.equal(stats.peakActive, 1);
  assert.equal(stats.dispatched, 1);
  assert.equal(stats.sessions, 1);
  gate.resolve();
  assert.equal(await running, 'done');
  await Promise.resolve();
  assert.equal(scheduler.stats().active, 0);
  assert.equal(scheduler.stats().sessions, 0, '空闲会话从会话表移除');
});

test('run：空 sessionId 归为 (unknown)（只影响归账文案）', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1, maxQueuePerSession: 1 });
  const gate = deferred<void>();
  const first = scheduler.run('', async () => {
    await gate.promise;
    return 1;
  });
  const queued = scheduler.run('', async () => 2);
  await assert.rejects(
    scheduler.run('', async () => 3),
    (error: unknown) => error instanceof LockError && /\(unknown\)/u.test(error.message),
  );
  gate.resolve();
  assert.equal(await first, 1);
  assert.equal(await queued, 2);
});

test('run：单会话排队达上限 ⇒ queue-full（不无限占内存）', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1, maxQueuePerSession: 1 });
  const gate = deferred<void>();
  const running = scheduler.run('s', async () => {
    await gate.promise;
    return 'run';
  });
  const queued = scheduler.run('s', async () => 'queued');
  await rejectsWithCode(scheduler.run('s', async () => 'third'), 'queue-full');
  assert.equal(scheduler.stats().waiting, 1);
  gate.resolve();
  assert.equal(await running, 'run');
  assert.equal(await queued, 'queued');
});

test('run：全局排队达上限 ⇒ queue-full，并清掉刚建的空会话（不泄漏会话表）', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1, maxQueuePerSession: 5, maxQueueTotal: 1 });
  const gate = deferred<void>();
  const running = scheduler.run('a', async () => {
    await gate.promise;
    return 'a-done';
  });
  const queued = scheduler.run('a', async () => 'a-queued');
  // 新会话 b 入队前被全局上限拦下：它刚建的空会话必须被删掉。
  await rejectsWithCode(scheduler.run('b', async () => 'b'), 'queue-full');
  assert.equal(scheduler.stats().sessions, 1, '只保留真正有排队项的会话 a');
  gate.resolve();
  assert.equal(await running, 'a-done');
  assert.equal(await queued, 'a-queued');
});

test('run：signal 已中止 ⇒ 排队前即拒（aborted）', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  const controller = new AbortController();
  controller.abort();
  await rejectsWithCode(
    scheduler.run('s', async () => 1, { signal: controller.signal }),
    'aborted',
  );
});

test('run：排队中被取消 ⇒ aborted，且队列与计数回退', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  const gate = deferred<void>();
  const running = scheduler.run('s', async () => {
    await gate.promise;
    return 'run';
  });
  const controller = new AbortController();
  const queued = scheduler.run('s', async () => 'never', { signal: controller.signal });
  assert.equal(scheduler.stats().waiting, 1);
  controller.abort();
  await rejectsWithCode(queued, 'aborted');
  assert.equal(scheduler.stats().waiting, 0);
  gate.resolve();
  assert.equal(await running, 'run');
});

test('run：排队超时 ⇒ timeout，且未执行任务体', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  const gate = deferred<void>();
  let ran = false;
  const running = scheduler.run('s', async () => {
    await gate.promise;
    return 'run';
  });
  const timedOut = scheduler.run(
    's',
    async () => {
      ran = true;
      return 'never';
    },
    { timeoutMs: 1 },
  );
  await rejectsWithCode(timedOut, 'timeout');
  assert.equal(ran, false);
  gate.resolve();
  assert.equal(await running, 'run');
});

test('run：权重被钳制到 [0.1, 10]，非有限值回落 1（虚拟时间可观测）', async () => {
  const heavy = new FairSessionScheduler({ limit: 1, weightOf: () => 100 });
  await heavy.run('s', async () => 1);
  await Promise.resolve();
  assert.equal(heavy.stats().virtualTime, 0.1, '权重 100 被夹到 10 ⇒ 1/10');

  const light = new FairSessionScheduler({ limit: 1, weightOf: () => 0 });
  await light.run('s', async () => 1);
  await Promise.resolve();
  assert.equal(light.stats().virtualTime, 10, '权重 0 被夹到 0.1 ⇒ 1/0.1');

  const broken = new FairSessionScheduler({ limit: 1, weightOf: () => Number.NaN });
  await broken.run('s', async () => 1);
  await Promise.resolve();
  assert.equal(broken.stats().virtualTime, 1, '非有限权重按 1');
});

test('run：两个会话同时排队时按 finish/seq 比较挑队头（多会话比较分支）', async () => {
  const scheduler = new FairSessionScheduler({ limit: 2 });
  const gates = [deferred<void>(), deferred<void>()];
  const runningA = scheduler.run('a', async () => {
    await gates[0]?.promise;
    return 'a1';
  });
  const runningB = scheduler.run('b', async () => {
    await gates[1]?.promise;
    return 'b1';
  });
  const queuedA = scheduler.run('a', async () => 'a2');
  const queuedB = scheduler.run('b', async () => 'b2');
  assert.equal(scheduler.stats().waiting, 2);
  for (const gate of gates) gate.resolve();
  assert.deepEqual(await Promise.all([runningA, runningB, queuedA, queuedB]), ['a1', 'b1', 'a2', 'b2']);
});

test('run：取消一个没有在跑任务、只排着队的会话 ⇒ 该会话条目被清掉', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  const gate = deferred<void>();
  const running = scheduler.run('a', async () => {
    await gate.promise;
    return 'a-done';
  });
  const controller = new AbortController();
  const queued = scheduler.run('b', async () => 'b-done', { signal: controller.signal });
  assert.equal(scheduler.stats().sessions, 2);
  controller.abort();
  await rejectsWithCode(queued, 'aborted');
  assert.equal(scheduler.stats().sessions, 1, 'b 的会话条目随取消一起删除');
  gate.resolve();
  assert.equal(await running, 'a-done');
});

test('run：任务体抛非 Error 值 ⇒ 包装成 Error 拒绝', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  await assert.rejects(
    scheduler.run('s', async () => {
      throw 'string-failure';
    }),
    (error: unknown) => error instanceof Error && error.message === 'string-failure',
  );
});

test('shared：同 key 返回同一实例；forgetShared(key) 只失效该键', () => {
  const pool = new FairSessionSchedulerPool();
  const first = pool.shared('shell:/a', { limit: 1 });
  const again = pool.shared('shell:/a', { limit: 9 });
  assert.equal(first, again, '首次选项生效，后续调用复用同一实例');
  pool.shared('shell:/b', { limit: 1 });
  pool.forgetShared('shell:/a');
  const recreated = pool.shared('shell:/a', { limit: 2 });
  assert.notEqual(recreated, first);
  assert.equal(recreated.stats().limit, 2);
});

test('shared：超上限时淘汰最旧的空闲实例', () => {
  const pool = new FairSessionSchedulerPool();
  const keys = Array.from({ length: FairSessionScheduler.MAX_SHARED_SCHEDULERS }, (_unused, index) => `k${String(index)}`);
  const created = keys.map((key) => pool.shared(key, { limit: 1 }));
  const extra = pool.shared('extra', { limit: 1 });
  assert.notEqual(extra, created[0]);
  // k0（最旧的空闲实例）已被淘汰 ⇒ 再次请求得到新实例。
  assert.notEqual(pool.shared('k0', { limit: 1 }), created[0]);
});

test('shared：全部实例活跃时宁可暂时超限，也不淘汰（不破坏公平性）', async () => {
  const pool = new FairSessionSchedulerPool();
  const gates: Deferred<void>[] = [];
  const keys = Array.from({ length: FairSessionScheduler.MAX_SHARED_SCHEDULERS }, (_unused, index) => `busy${String(index)}`);
  const instances = keys.map((key) => pool.shared(key, { limit: 1 }));
  for (const [index, instance] of instances.entries()) {
    const gate = deferred<void>();
    gates.push(gate);
    void instance.run(`s${String(index)}`, async () => {
      await gate.promise;
    });
  }
  pool.forgetShared();
  const extra = pool.shared('busy-extra', { limit: 1 });
  // 活跃实例一个都没被淘汰：原实例仍是同一对象。
  assert.equal(pool.shared('busy0', { limit: 1 }), instances[0]);
  assert.notEqual(extra, instances[0]);
  for (const gate of gates) gate.resolve();
  await Promise.resolve();
});

test('forgetShared()：无参清空全部共享实例', () => {
  const pool = new FairSessionSchedulerPool();
  const a = pool.shared('clear:a', { limit: 1 });
  pool.forgetShared();
  assert.notEqual(pool.shared('clear:a', { limit: 1 }), a);
});

test('不同调度池中同名资源的并发上限互不覆盖', () => {
  const a = new FairSessionSchedulerPool().shared('shell', { limit: 1 });
  const b = new FairSessionSchedulerPool().shared('shell', { limit: 3 });
  assert.equal(a.stats().limit, 1);
  assert.equal(b.stats().limit, 3);
});
