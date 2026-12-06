/**
 * SessionStateStore 的会话上限可注入（2026-12-05 CR P2：上限此前硬编码 64，装配方无法按部署调整）。
 *
 * 判据：构造时给 2，登记 3 个会话后只保留 2 个；被驱逐的会话再次取用会重建新实例。
 * 非法值（0/负数/NaN）夹到合法下界，不引入无界 Map。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SessionStateStore } from '../../src/kernel/core/session/sessionStateStore.ts';

test('会话上限可注入：超过上限即驱逐最旧的非在跑会话', () => {
  const store = new SessionStateStore(2);
  const first = store.sessionOf('a');
  store.sessionOf('b');
  store.sessionOf('c');
  assert.equal(store.size(), 2);
  assert.notEqual(store.sessionOf('a'), first);
});

test('非法上限夹到 1，不出现无界/零容量', () => {
  const store = new SessionStateStore(0);
  store.sessionOf('a');
  store.sessionOf('b');
  assert.equal(store.size(), 1);
});

test('已预留（reserve→open）的会话不参与驱逐：状态实例保持同一份', () => {
  const pinned = new Set(['a']);
  const store = new SessionStateStore(2, (sessionId) => pinned.has(sessionId));
  const first = store.sessionOf('a');
  store.sessionOf('b');
  store.sessionOf('c');
  assert.equal(store.size(), 2);
  assert.equal(store.sessionOf('a'), first, '被预留的会话不得被 LRU 驱逐');
});