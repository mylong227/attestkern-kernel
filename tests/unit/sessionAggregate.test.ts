/**
 * `Session` 聚合生命周期判据：身份复用 / 回合计数 / 关闭 fail-closed / LRU 驱逐 / clear 回收。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Session } from '../../src/kernel/core/session/session.ts';
import { SessionStateStore } from '../../src/kernel/core/session/sessionStateStore.ts';

test('Session：beginTurn 自增并续命；endTurn 只续命；快照不可变', () => {
  const session = new Session('s1', 1000);
  assert.equal(session.turns, 0);
  assert.equal(session.beginTurn(2000), 1);
  assert.equal(session.beginTurn(3000), 2);
  assert.equal(session.turns, 2);
  assert.equal(session.lastUsedAt, 3000);
  session.endTurn(4000);
  assert.equal(session.turns, 2);
  assert.equal(session.lastUsedAt, 4000);
  assert.deepEqual(session.snapshot(), {
    id: 's1',
    turns: 2,
    createdAt: 1000,
    lastUsedAt: 4000,
    closed: false,
    running: false,
  });
});

test('Session：回合租约 attach/detach；运行中拒绝 close', () => {
  const session = new Session('s1');
  const lease = { cancel: {}, persister: {} };
  session.attachTurn(lease);
  assert.equal(session.running, true);
  assert.equal(session.snapshot().running, true);
  assert.equal(session.close(), false, '运行中不得关闭');
  assert.equal(session.detachTurn(lease), true);
  assert.equal(session.running, false);
  assert.equal(session.detachTurn(lease), false);
});

test('Session：close 幂等；关闭后 beginTurn fail-closed', () => {
  const session = new Session('s1');
  assert.equal(session.close(), true);
  assert.equal(session.close(), false);
  assert.equal(session.closed, true);
  assert.throws(() => session.beginTurn(), /已关闭/);
});

test('SessionStateStore：同一 id 复用聚合；of 与 sessionOf.state 同源', () => {
  const store = new SessionStateStore();
  const first = store.sessionOf('s1');
  const again = store.sessionOf('s1');
  assert.equal(first, again);
  assert.equal(store.of('s1'), first.state);
  assert.equal(store.size(), 1);
});

test('SessionStateStore：close 移除并关闭；clear 关闭全部', () => {
  const store = new SessionStateStore();
  const a = store.sessionOf('a');
  const b = store.sessionOf('b');
  assert.equal(store.close('a'), true);
  assert.equal(a.closed, true);
  assert.equal(store.close('a'), false);
  assert.equal(store.size(), 1);
  store.clear();
  assert.equal(b.closed, true);
  assert.equal(store.size(), 0);
});

test('SessionStateStore：超上限驱逐最旧会话并关闭它', () => {
  const store = new SessionStateStore();
  const first = store.sessionOf('oldest');
  for (let index = 0; index < SessionStateStore.MAX_SESSIONS; index += 1) {
    store.sessionOf(`s${String(index)}`);
  }
  assert.equal(store.size(), SessionStateStore.MAX_SESSIONS);
  assert.equal(first.closed, true, '最旧会话必须被 close，而不是只从 Map 删除');
});
