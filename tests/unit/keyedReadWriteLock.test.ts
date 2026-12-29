/**
 * 键控读写锁判据（进程内多读者 / 单写者 / FIFO + 写者优先）。
 *
 * 钉住三条不变量：读读并行、写写互斥、写者优先且 FIFO；以及三条收尾：释放幂等、
 * 超时与取消把等待者摘出队列（不占位、不泄漏）、空闲后清理 key（Map 不无界增长）。
 * 顺序全部由调用次序决定：等待态用 `stats()` 观察，推进只靠释放与微任务排空；
 * 只有超时用例（⑥）真的等到定时器触发，不依赖机器快慢。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { KeyedReadWriteLock } from '../../src/foundation/concurrency/keyedReadWriteLock.ts';
import { LockError } from '../../src/foundation/concurrency/lockError.ts';
import type { LockRelease } from '../../src/foundation/concurrency/keyedReadWriteLock.ts';
import { LockEntry } from '../../src/foundation/concurrency/keyedReadWriteLock/lockEntry.ts';
import type { Waiter } from '../../src/foundation/concurrency/keyedReadWriteLock/waiter.ts';

/** 排空微任务：让已兑现的等待者跑完它的 then 回调。 */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
};

/** 取失败类别（断言用：不是 LockError 时给出可读的失败信息）。 */
const codeOf = (error: unknown): string =>
  error instanceof LockError ? error.code : `非 LockError：${String(error)}`;

test('① 读读并行：同一 key 多个读者同时持有，写者必须等读者全部退出', async () => {
  const lock = new KeyedReadWriteLock();
  const releaseA = await lock.acquireRead('k');
  const releaseB = await lock.acquireRead('k');
  assert.deepEqual(lock.stats(), { keys: 1, readers: 2, writers: 0, waiters: 0, peakReaders: 2, peakWriters: 0 });
  let entered = false;
  const write = lock.acquireWrite('k').then((release: LockRelease) => {
    entered = true;
    return release;
  });
  await settle();
  assert.equal(entered, false, '有读者时写者不得进入');
  assert.equal(lock.stats().waiters, 1);
  releaseA();
  await settle();
  assert.equal(entered, false, '还有一个读者，写者继续等');
  releaseB();
  const releaseWrite = await write;
  assert.equal(lock.stats().writers, 1);
  assert.equal(lock.stats().peakWriters, 1);
  releaseWrite();
  assert.equal(lock.stats().keys, 0, '空闲后清理 key');
});

test('② 写者优先：队列里有写者时，后到的读者排到写者之后', async () => {
  const lock = new KeyedReadWriteLock();
  const releaseFirst = await lock.acquireRead('k');
  const order: string[] = [];
  const write = lock.acquireWrite('k').then((release: LockRelease) => {
    order.push('write');
    return release;
  });
  const read = lock.acquireRead('k').then((release: LockRelease) => {
    order.push('read');
    return release;
  });
  await settle();
  assert.equal(lock.stats().waiters, 2);
  releaseFirst();
  const releaseWrite = await write;
  await settle();
  assert.deepEqual(order, ['write'], '写者先进入，后到的读者仍在排队');
  assert.equal(lock.stats().waiters, 1);
  releaseWrite();
  const releaseRead = await read;
  assert.deepEqual(order, ['write', 'read']);
  releaseRead();
  assert.equal(lock.stats().keys, 0);
});

test('③ 写写互斥且 FIFO：同一 key 同时最多一个写者，多个写者按请求顺序进入', async () => {
  const lock = new KeyedReadWriteLock();
  const order: string[] = [];
  const releases: Promise<LockRelease>[] = [];
  for (const label of ['w0', 'w1', 'w2']) {
    releases.push(lock.acquireWrite('k').then((release: LockRelease) => {
      order.push(label);
      return release;
    }));
  }
  await settle();
  assert.deepEqual(order, ['w0']);
  assert.equal(lock.stats().writers, 1, '同时只有一个写者');
  assert.equal(lock.stats().waiters, 2);
  for (const pending of releases) {
    const release = await pending;
    assert.equal(lock.stats().writers, 1);
    release();
  }
  assert.deepEqual(order, ['w0', 'w1', 'w2'], '按请求顺序进入');
  assert.equal(lock.stats().keys, 0);
});

test('④ 队首连续读者一起放行：写者释放后，排在它后面的多个读者同时进入', async () => {
  const lock = new KeyedReadWriteLock();
  const releaseWrite = await lock.acquireWrite('k');
  const pending = [lock.acquireRead('k'), lock.acquireRead('k'), lock.acquireRead('k')];
  await settle();
  assert.equal(lock.stats().waiters, 3);
  releaseWrite();
  const releases = await Promise.all(pending);
  assert.equal(lock.stats().readers, 3);
  for (const release of releases) release();
  assert.equal(lock.stats().keys, 0);
});

test('⑤ 释放幂等：同一个释放函数调用两次不会多扣一个读者', async () => {
  const lock = new KeyedReadWriteLock();
  const releaseA = await lock.acquireRead('k');
  const releaseB = await lock.acquireRead('k');
  releaseA();
  releaseA();
  assert.equal(lock.stats().readers, 1, '重复释放不得把读者数扣成 0');
  let entered = false;
  const write = lock.acquireWrite('k').then((release: LockRelease) => {
    entered = true;
    return release;
  });
  await settle();
  assert.equal(entered, false, '另一个读者仍持有，写者不得进入');
  releaseB();
  const releaseWrite = await write;
  releaseWrite();
  assert.equal(lock.stats().keys, 0);
});

test('⑥ 超时：排队等待超时即拒绝 timeout，等待者摘出队列，锁状态干净', async () => {
  const lock = new KeyedReadWriteLock();
  const releaseWrite = await lock.acquireWrite('k');
  const waiting = lock.acquireRead('k', { timeoutMs: 20 });
  await settle();
  assert.equal(lock.stats().waiters, 1);
  await assert.rejects(waiting, (error: unknown) => codeOf(error) === 'timeout');
  assert.equal(lock.stats().waiters, 0, '超时的等待者必须摘出队列');
  releaseWrite();
  assert.equal(lock.stats().keys, 0);
});

for (const mode of ['aborted', 'timeout']) {
  test(`队首写者退出（${mode}）立即放行兼容读者，后续写者保持顺序`, async () => {
    const lock = new KeyedReadWriteLock();
    const first = await lock.acquireRead('k');
    const controller = new AbortController();
    const head = lock.acquireWrite('k', mode === 'aborted' ? { signal: controller.signal } : { timeoutMs: 1 });
    const readers = [lock.acquireRead('k'), lock.acquireRead('k')];
    const writer = lock.acquireWrite('k');
    const last = lock.acquireRead('k');
    controller.abort();
    await assert.rejects(head, (error: unknown) => codeOf(error) === mode);
    assert.equal(lock.stats().readers, 3);
    assert.equal(lock.stats().waiters, 2);
    for (const release of await Promise.all(readers)) release();
    assert.equal(lock.stats().writers, 0);
    first();
    const releaseWriter = await writer;
    assert.equal(lock.stats().waiters, 1);
    releaseWriter();
    (await last)();
    assert.equal(lock.stats().keys, 0);
  });
}

test('写锁未释放时暂停调度，释放后跳过已结束的读写等待者', () => {
  const entry = new LockEntry();
  entry.writer = true;
  const unexpected = (): never => assert.fail('不应二次结算等待者');
  const read: Waiter = { mode: 'read', settled: true, resolve: unexpected, reject: unexpected };
  entry.enqueue(read);
  entry.enqueue({ ...read, mode: 'write' });
  entry.drain(unexpected);
  assert.equal(entry.waiting, 2);
  entry.writer = false;
  entry.drain(unexpected);
  assert.equal(entry.remove(read), false);
  assert.equal(entry.waiting, 0);
});

test('读锁授予后，已排队的超时和取消回调即使晚到也不能释放持有权', async () => {
  const lock = new KeyedReadWriteLock();
  const writer = await lock.acquireWrite('late');
  const controller = new AbortController();
  const timer = vi.spyOn(globalThis, 'setTimeout');
  const subscribe = vi.spyOn(controller.signal, 'addEventListener');
  try {
    const waiting = lock.acquireRead('late', { signal: controller.signal, timeoutMs: 1_000 });
    const timeout = timer.mock.calls[0]?.[0];
    const abort = subscribe.mock.calls[0]?.[1];
    writer();
    const reader = await waiting;
    assert.equal(typeof timeout, 'function');
    assert.equal(typeof abort, 'function');
    Reflect.apply(timeout as () => void, undefined, []);
    Reflect.apply(abort as () => void, controller.signal, [new Event('abort')]);
    assert.equal(lock.stats().readers, 1);
    reader();
    assert.equal(lock.stats().keys, 0);
  } finally {
    subscribe.mockRestore();
    timer.mockRestore();
  }
});

test('⑦ 取消：排队中被取消即拒绝 aborted，摘出队列且不占位', async () => {
  const lock = new KeyedReadWriteLock();
  const releaseWrite = await lock.acquireWrite('k');
  const controller = new AbortController();
  const cancelled = lock.acquireRead('k', { signal: controller.signal });
  const survivor = lock.acquireRead('k');
  await settle();
  assert.equal(lock.stats().waiters, 2);
  controller.abort('user');
  await assert.rejects(cancelled, (error: unknown) => codeOf(error) === 'aborted');
  assert.equal(lock.stats().waiters, 1, '被取消的等待者必须摘出队列');
  releaseWrite();
  const releaseSurvivor = await survivor;
  assert.equal(lock.stats().readers, 1, '后面的等待者照常获得');
  releaseSurvivor();
  assert.equal(lock.stats().keys, 0);
});

test('⑧ 已取消的信号在快路径上即被拒绝：无人竞争也不进入临界区，且不留下 key', async () => {
  const lock = new KeyedReadWriteLock();
  const signal = AbortSignal.abort('user');
  await assert.rejects(lock.acquireRead('k', { signal }), (error: unknown) => codeOf(error) === 'aborted');
  await assert.rejects(lock.acquireWrite('k', { signal }), (error: unknown) => codeOf(error) === 'aborted');
  assert.equal(lock.stats().keys, 0, '未进入临界区就不得建 key');
  // 同一把锁之后仍可正常使用。
  const release = await lock.acquireWrite('k');
  assert.equal(lock.stats().writers, 1);
  release();
});

test('⑨ 不同 key 互不影响：一个 key 的写锁不挡另一个 key 的读写；峰值写者跨 key 合计', async () => {
  const lock = new KeyedReadWriteLock();
  const releaseA = await lock.acquireWrite('a');
  const releaseB = await lock.acquireWrite('b');
  const releaseRead = await lock.acquireRead('c');
  assert.equal(lock.stats().keys, 3);
  assert.equal(lock.stats().writers, 2, '两个 key 上同时各有一个写者');
  assert.equal(lock.stats().peakWriters, 2, '峰值写者计的是跨 key 同时持有的写锁数');
  releaseRead();
  releaseB();
  assert.equal(lock.stats().peakWriters, 2, '释放不回落历史峰值');
  releaseA();
  assert.equal(lock.stats().keys, 0);
});

test('⑩ 写锁释放幂等：后继写者已被放行之后，过期的重复释放不得扣穿计数、不得错放行排队者', async () => {
  const lock = new KeyedReadWriteLock();
  const releaseFirst = await lock.acquireWrite('k');
  const second = lock.acquireWrite('k');
  await settle();
  assert.equal(lock.stats().waiters, 1, '第二个写者在排队');
  releaseFirst();
  const releaseSecond = await second;
  assert.equal(lock.stats().writers, 1, '第二个写者已持锁');
  releaseFirst();
  assert.equal(lock.stats().writers, 1, '过期的重复释放不得扣穿后继写者的计数');
  let entered = false;
  const third = lock.acquireWrite('k').then((release: LockRelease) => {
    entered = true;
    return release;
  });
  await settle();
  assert.equal(entered, false, '后继写者仍持锁，第三个写者不得进入');
  releaseSecond();
  const releaseThird = await third;
  assert.equal(lock.stats().peakWriters, 1);
  releaseThird();
  assert.equal(lock.stats().keys, 0, '全部释放后清理 key');
});
