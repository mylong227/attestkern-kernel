/**
 * 事件日志 hydrate 必须能承载大存档（2026-11-10 内存/健壮性审计回归）。
 *
 * 旧实现 `this.events.push(...events)` 用展开实参：引擎对展开元素数有上限（本机实测
 * 约 12 万条即抛 `RangeError: Maximum call stack size exceeded`），而 resume/fork 载入的
 * 是整份存档 ⇒ 长会话超过该阈值后**永久打不开**（异常发生在 open 之前）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';

test('hydrate 20 万条事件不抛 RangeError，顺序与快照一致', () => {
  const log = new AppendOnlyEventLog();
  const sample = eventFactory.user('sess-large', '历史事件');
  const events = new Array(200_000).fill(sample);
  log.hydrate(events as readonly typeof sample[]);
  assert.equal(log.size(), 200_000);
  assert.equal(log.snapshot()[199_999], sample);
  assert.equal(log.latest(), sample);
});
