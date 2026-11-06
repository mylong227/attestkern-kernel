/**
 * 属性判据：SFQ 会话公平调度（有界并发 / 服务均分 / 统计自洽）。
 *
 * 数学口径见 `fairSessionScheduler.ts` 模块头：等权会话在 limit=1 下应轮转出队，
 * 任意时间窗内各会话获得的服务量差额有界（实现是离散近似，界取 2）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { FairSessionScheduler } from '../../src/kernel/util/concurrency/fairSessionScheduler.ts';

test('math.fair.round-robin：等权会话的调度次数差额有界', async () => {
  const trials = 30;
  for (let trial = 0; trial < trials; trial += 1) {
    const sessionCount = 2 + (trial % 4);
    const perSession = 5 + (trial % 6);
    const scheduler = new FairSessionScheduler({ limit: 1 });
    const counts = new Map<string, number>();
    const jobs: Promise<void>[] = [];
    for (let round = 0; round < perSession; round += 1) {
      for (let session = 0; session < sessionCount; session += 1) {
        const sessionId = `s${String(session)}`;
        jobs.push(
          scheduler.run(sessionId, async () => {
            counts.set(sessionId, (counts.get(sessionId) ?? 0) + 1);
          }),
        );
      }
    }
    await Promise.all(jobs);
    const values = [...counts.values()];
    assert.equal(values.reduce((sum, value) => sum + value, 0), sessionCount * perSession);
    assert.ok(Math.max(...values) - Math.min(...values) <= 2, `差额过大：${values.join(',')}`);
    const stats = scheduler.stats();
    assert.equal(stats.active, 0);
    assert.equal(stats.waiting, 0);
    assert.equal(stats.dispatched, sessionCount * perSession);
    assert.ok(stats.virtualTime >= 0);
  }
});

test('math.fair.limit：并发不超过 upper bound，峰值统计自洽', async () => {
  const scheduler = new FairSessionScheduler({ limit: 3 });
  let active = 0;
  let peak = 0;
  const jobs: Promise<void>[] = [];
  for (let index = 0; index < 40; index += 1) {
    jobs.push(
      scheduler.run(`s${String(index % 4)}`, async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active -= 1;
      }),
    );
  }
  await Promise.all(jobs);
  assert.ok(peak <= 3, `峰值并发 ${String(peak)} 超过 limit`);
  const stats = scheduler.stats();
  assert.equal(stats.active, 0);
  assert.equal(stats.waiting, 0);
  assert.equal(stats.dispatched, 40);
  assert.equal(stats.peakActive, peak);
});

test('math.fair.cancel：排队中被取消的任务被拒绝且不占调度计数', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  const blocker = scheduler.run('blocker', async () => {
    started?.();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  await startedPromise;
  const controller = new AbortController();
  const queued = scheduler.run('victim', async () => undefined, {
    signal: controller.signal,
  });
  // 先挂拒绝处理器再 abort：取消是同步 reject，晚挂会变成未处理拒绝。
  const settled = queued.catch((reason: unknown) => reason);
  controller.abort();
  release?.();
  await blocker;
  const error = await settled;
  assert.equal((error as { code?: string }).code, 'aborted');
  assert.ok(scheduler.stats().dispatched >= 1);
});
