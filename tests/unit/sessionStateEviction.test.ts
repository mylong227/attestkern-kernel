/**
 * 会话状态 LRU：驱逐必须跳过正在跑的会话。
 *
 * 回归：旧实现超 64 个即删最旧条目（即使该会话有 active lease），在跑会话的
 * 跨回合状态（前缀计量 / 工具稳定集 / 压缩游标）被静默重置。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionTurnLease } from '../../src/kernel/core/session/session.ts';
import { SessionStateStore } from '../../src/kernel/core/session/sessionStateStore.ts';

test('LRU 驱逐跳过在跑会话（宁可暂时超限也不摘）', () => {
  const store = new SessionStateStore();
  const limit = SessionStateStore.MAX_SESSIONS;
  for (let index = 0; index < limit; index += 1) store.sessionOf(`s${String(index)}`);
  // 最旧会话正在跑：驱逐必须跳到下一个非在跑会话。
  store.sessionOf('s0').attachTurn({} as SessionTurnLease);

  store.sessionOf('overflow');
  assert.equal(store.size(), limit, '总条数仍在上限内（驱逐了一个非在跑会话）');
  assert.equal(store.sessionOf('s0').snapshot().running, true, '在跑会话不得被驱逐');
  assert.equal(store.sessionOf('s0').snapshot().turns, 0, '同一实例仍在（未被重建）');
});
