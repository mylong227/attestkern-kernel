/**
 * 插话队列必须有界且可清空（2026-11-10 内存审计回归）。
 *
 * 队列项可携带图片/文件附件（base64/整段正文），而旧实现只在 take 抽空时删键：
 * 对已结束/未在跑的会话 enqueue 会永久驻留；单会话也无条数上限。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SteeringQueue } from '../../src/kernel/core/steering/steeringQueue.ts';

test('单会话上限：超限 enqueue 返回 false，不静默膨胀', () => {
  const queue = new SteeringQueue();
  for (let i = 0; i < SteeringQueue.MAX_PENDING_PER_SESSION; i += 1) {
    assert.equal(queue.enqueue('sess', `第 ${String(i)} 条`), true);
  }
  assert.equal(queue.enqueue('sess', '超限的一条'), false);
  assert.equal(queue.size('sess'), SteeringQueue.MAX_PENDING_PER_SESSION);
});

test('回合收尾可清空未消费项并如实返回条数', () => {
  const queue = new SteeringQueue();
  queue.enqueue('sess', { text: '带附件', images: [{ mediaType: 'image/png', data: 'AAAA' }] });
  queue.enqueue('other', '另一会话');
  assert.equal(queue.clear('sess'), 1);
  assert.equal(queue.size('sess'), 0);
  assert.equal(queue.size('other'), 1, '清空按会话隔离');
});
