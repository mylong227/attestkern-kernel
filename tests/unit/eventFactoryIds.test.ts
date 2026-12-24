import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { EventFactory } from '../../src/kernel/composition/eventFactory.ts';

test('同一毫秒内两个事件工厂交错生成的标识不重复', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) });
  try {
    const first = new EventFactory();
    const second = new EventFactory();
    const ids = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      ids.add(first.user('session', 'input').id);
      ids.add(second.user('session', 'input').id);
    }
    assert.equal(ids.size, 200);
  } finally {
    vi.useRealTimers();
  }
});
