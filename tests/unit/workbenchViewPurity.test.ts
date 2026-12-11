import assert from 'node:assert/strict';
import { test } from 'vitest';
import { SessionProjector } from '../../src/kernel/workbench/projectSession/sessionProjector.ts';
import type { SessionEvent } from '../../src/index.ts';

test('workbench-view 在 Node 侧功能完好（同构口径）：投影 + 合并可直接调用', () => {
  const events: SessionEvent[] = [
    { id: 'i1', type: 'user', sessionId: 's', timestamp: 't1', seq: 1, payload: { content: 'a' } },
  ];
  const state = SessionProjector.project(events);
  assert.equal(state.messages[0]?.content, 'a');
  assert.equal(SessionProjector.mergeEvents(events, events).length, 1, '按 id 去重');
});
