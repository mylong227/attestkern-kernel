/**
 * 覆盖补收口（批次 400b）：`core/steering/steeringQueue.ts` 残余分支。
 *
 * 基线（rows11）：0 语句 / 8 分支。补的是：空内容（纯空白/空附件）、附件信道、
 * take 的缺键与抽空删键、size 缺省值。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SteeringQueue } from '../../../../src/kernel/core/steering/steeringQueue.ts';

test('enqueue：无文本且无附件时拒收（空串 / 空白 / 空附件数组）', () => {
  const queue = new SteeringQueue();
  assert.equal(queue.enqueue('s', ''), false);
  assert.equal(queue.enqueue('s', { text: '   ' }), false);
  assert.equal(queue.enqueue('s', { text: '', images: [], files: [] }), false);
  assert.equal(queue.size('s'), 0);
});

test('enqueue：纯附件（文件信道）视为有内容', () => {
  const queue = new SteeringQueue();
  assert.equal(
    queue.enqueue('s', {
      text: '',
      files: [{ name: 'a.txt', mediaType: 'text/plain', data: 'eA==' }],
    }),
    true,
  );
  assert.equal(queue.take('s')?.files?.length, 1);
});

test('take：缺失会话返回 undefined；抽走最后一条后删键并归零', () => {
  const queue = new SteeringQueue();
  assert.equal(queue.take('missing'), undefined);
  assert.equal(queue.enqueue('s', '唯一一条'), true);
  assert.equal(queue.take('s')?.text, '唯一一条');
  assert.equal(queue.size('s'), 0);
  assert.equal(queue.take('s'), undefined, '抽空后不得留下空数组键');
});

test('clear：缺失会话返回 0；有内容返回被清条数', () => {
  const queue = new SteeringQueue();
  assert.equal(queue.clear('missing'), 0);
  queue.enqueue('s', 'a');
  queue.enqueue('s', 'b');
  assert.equal(queue.clear('s'), 2);
});
