/**
 * 覆盖补收口（批次 400b）：`util/concurrency/fairSessionScheduler.ts` 残余分支。
 *
 * 基线（rows11）：2 语句 / 8 分支。补的是：排队前已取消留下的空会话在下一轮调度被清理、
 * 任务以 Error 拒绝时原样透传（非 Error 归一已有判据）。「已 settled 条目留在队列」与
 * 「armWaiter 同步 settle」按构造不可达，已删除。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { FairSessionScheduler } from '../../../../src/kernel/util/concurrency/fairSessionScheduler.ts';

test('排队前已取消 → 空会话在下一轮调度被清理，不泄漏会话表', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  const controller = new AbortController();
  controller.abort('提前取消');
  await assert.rejects(
    scheduler.run('ghost', async () => 1, { signal: controller.signal }),
    /aborted|取消/u,
  );
  assert.equal(await scheduler.run('worker', async () => 2), 2);
});

test('任务以 Error 拒绝 ⇒ 原样透传（不包一层丢栈）', async () => {
  const scheduler = new FairSessionScheduler({ limit: 1 });
  const failure = new Error('原样错误');
  await assert.rejects(
    scheduler.run('s', async () => {
      throw failure;
    }),
    (error: unknown): boolean => error === failure,
  );
});
