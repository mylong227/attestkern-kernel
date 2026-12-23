/**
 * 单元测试：事件日志失效即重建快照（M8-P0，调研底稿 history/RESEARCH-2026-11.md）。
 *
 * 契约四条：
 *  1. 无写入的两次 snapshot() 返回**同一**数组引用（O(1) 读路径的前提）；
 *  2. append / rewindTo / hydrate 任一写入后失效重建，内容与 `all()` 逐位一致；
 *  3. 快照冻结——误改写立即 TypeError（fail-closed），不静默污染事实源；
 *  4. `all()` 公开契约不变：仍每次浅拷贝、可变更、外部改动不影响内部状态。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import type { SessionEvent } from '../../src/index.ts';

test('m8-eventlog-snapshot: 无写入间快照身份稳定；append 后失效重建', () => {
  const log = new AppendOnlyEventLog();
  const first = log.snapshot();
  assert.equal(log.snapshot(), first); // 稳态：同一引用（O(1) 读的前提）
  log.append(eventFactory.user('s', 'hello'));
  const second = log.snapshot();
  assert.notEqual(second, first); // append 失效
  assert.equal(second.length, 1);
  assert.equal(log.snapshot(), second); // 再次读取：复用重建结果
});

test('m8-eventlog-snapshot: rewind/hydrate 失效；内容与 all() 逐位一致', () => {
  const log = new AppendOnlyEventLog();
  log.append(eventFactory.user('s', 'a'));
  log.append(eventFactory.user('s', 'b'));
  log.snapshot();
  assert.equal(log.rewindTo(1), 1);
  assert.equal(log.snapshot().length, 1);
  log.hydrate([eventFactory.user('s', 'c')]);
  const snap = log.snapshot();
  const copy = log.all();
  assert.equal(snap.length, copy.length);
  for (let i = 0; i < snap.length; i++) assert.equal(snap[i], copy[i]);
});

test('m8-eventlog-snapshot: 快照冻结（fail-closed），all() 契约不变', () => {
  const log = new AppendOnlyEventLog();
  log.append(eventFactory.user('s', 'a'));
  const snap = log.snapshot() as unknown as SessionEvent[];
  assert.throws(() => snap.push(eventFactory.user('s', 'x')), TypeError); // 误改写立即抛错
  assert.equal(log.size(), 1); // 事实源未被污染
  const mutable = log.all();
  mutable.push(eventFactory.user('s', 'y')); // all() 仍可变更
  assert.equal(log.size(), 1); // 外部改动不影响内部状态（原契约）
});
