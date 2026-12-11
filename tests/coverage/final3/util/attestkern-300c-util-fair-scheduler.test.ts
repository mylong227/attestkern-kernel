/**
 * attestkern-300c / util：公平调度器残余分支（取消/超时/拒绝归一/队列上限）。
 *
 * 背景：`fairSessionScheduler` 在基线里缺 2 语句 / 8 分支。补的是
 *  - 任务以非 Error 值拒绝时的归一（`new Error(String(...))`）；
 *  - 排队中被 AbortSignal 取消 / 排队超时两条拒绝路径；
 *  - 单会话与全局队列上限的拒绝；
 *  - 非法权重回落缺省 1（不产生 NaN 标签）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { FairSessionScheduler } from '../../../../src/kernel/util/concurrency/fairSessionScheduler.ts';
import { LockError } from '../../../../src/kernel/util/concurrency/lockError.ts';

/** 可手动兑现的闸门。 */
const deferred = (): { readonly promise: Promise<void>; readonly resolve: () => void } => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** 让已排队的微任务跑完。 */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test('非 Error 拒绝：抛出字符串也归一为 Error（不丢 message）', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  await assert.rejects(
    scheduler.run('s', async () => {
      throw 'boom';
    }),
    (error: unknown) => error instanceof Error && error.message === 'boom',
  );
});

test('排队取消：AbortSignal 在排队中 abort ⇒ LockError(aborted) 且不启动任务', async () => {
  const gate = deferred();
  const scheduler = new FairSessionScheduler({ limit: 1 });
  let started = false;
  const running = scheduler.run('A', async () => {
    await gate.promise;
  });
  await flush();
  const controller = new AbortController();
  const queued = scheduler.run(
    'B',
    async () => {
      started = true;
    },
    { signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(queued, (error: unknown) => error instanceof LockError && error.code === 'aborted');
  gate.resolve();
  await running;
  await flush();
  assert.equal(started, false, '被取消的排队任务不得执行');
  assert.equal(scheduler.stats().active, 0);
  assert.equal(scheduler.stats().waiting, 0);
});

test('排队超时：timeoutMs 到点 ⇒ LockError(timeout)', async () => {
  const gate = deferred();
  const scheduler = new FairSessionScheduler({ limit: 1 });
  const running = scheduler.run('A', async () => {
    await gate.promise;
  });
  await flush();
  const queued = scheduler.run('B', async () => undefined, { timeoutMs: 5 });
  await assert.rejects(queued, (error: unknown) => error instanceof LockError && error.code === 'timeout');
  gate.resolve();
  await running;
});

test('单会话队列上限：超出即 queue-full 拒绝', async () => {
  const gate = deferred();
  const scheduler = new FairSessionScheduler({ limit: 1, maxQueuePerSession: 1 });
  const running = scheduler.run('A', async () => {
    await gate.promise;
  });
  await flush();
  const queued = scheduler.run('A', async () => undefined);
  await assert.rejects(
    scheduler.run('A', async () => undefined),
    (error: unknown) => error instanceof LockError && error.code === 'queue-full',
  );
  gate.resolve();
  await running;
  await queued;
});

test('非法权重：NaN / Infinity 回落 1，调度不悬挂', async () => {
  const scheduler = new FairSessionScheduler({
    limit: 1,
    weightOf: (sessionId) => (sessionId === 'nan' ? Number.NaN : Number.POSITIVE_INFINITY),
  });
  const results = await Promise.all([
    scheduler.run('nan', async () => 1),
    scheduler.run('inf', async () => 2),
  ]);
  assert.deepEqual(results, [1, 2]);
});
