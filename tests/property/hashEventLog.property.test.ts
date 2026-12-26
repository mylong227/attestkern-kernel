/**
 * 属性判据：哈希链与事件日志（确定性 / 前缀 / 篡改检出）。
 *
 * 这两类结构是「可审计」的底座：链哈希必须对输入敏感且确定，事件日志必须只追加、
 * 回卷只能截断、快照与全量读逐位一致。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { HashChain } from '../../src/kernel/receipts/hashChain.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { property } from './harness.ts';

const eventOf = (seq: number): SessionEvent => {
  return {
    id: `e${String(seq)}`,
    type: seq % 2 === 0 ? 'assistant' : 'user',
    sessionId: 's',
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload: { content: `c${String(seq)}` },
  };
}

test('math.hashchain.deterministic：同输入同哈希，任一输入变化即变', () => {
  property('哈希链确定性', 0x4a11, 200, (random) => {
    const prev = random.string(32);
    const canonical = random.string(64);
    const sep = random.pick(['\u0000', ' ', '|']);
    const hash = HashChain.hash(prev, canonical, sep);
    assert.equal(hash, HashChain.hash(prev, canonical, sep));
    assert.equal(hash.length, 64);
    assert.notEqual(hash, HashChain.hash(`${prev}x`, canonical, sep));
    assert.notEqual(hash, HashChain.hash(prev, `${canonical}x`, sep));
  });
});

test('math.hashchain.hmac：注入 key 后与裸 SHA256 不同，且同 key 可复算', () => {
  property('哈希链 HMAC', 0x4a12, 100, (random) => {
    const prev = random.string(16);
    const canonical = random.string(32);
    const key = random.string(16) || 'k';
    const plain = HashChain.hash(prev, canonical, '|');
    const signed = HashChain.hash(prev, canonical, '|', key);
    assert.notEqual(signed, plain);
    assert.equal(signed, HashChain.hash(prev, canonical, '|', key));
  });
});

test('math.eventlog.prefix：任意追加/回卷序列后，内容始终是期望前缀', () => {
  property('事件日志前缀', 0xe001, 150, (random) => {
    const log = new AppendOnlyEventLog();
    const expected: SessionEvent[] = [];
    for (let step = 0; step < 40; step += 1) {
      if (expected.length > 0 && random.bool(0.25)) {
        const keep = random.int(0, expected.length);
        log.rewindTo(keep);
        expected.length = keep;
      } else {
        const event = eventOf(step + 1);
        log.append(event);
        expected.push(event);
      }
      assert.equal(log.size(), expected.length);
      assert.deepEqual(log.all(), expected);
      assert.deepEqual(log.snapshot(), expected);
    }
  });
});

test('math.eventlog.hydrate：新实例水合等价于逐条追加', () => {
  property('事件日志水合', 0xe002, 100, (random) => {
    const events = Array.from({ length: random.int(0, 30) }, (_, index) => eventOf(index + 1));
    const hydrated = new AppendOnlyEventLog();
    hydrated.hydrate(events);
    assert.deepEqual(hydrated.all(), events);
    assert.equal(hydrated.latest()?.seq, events.at(-1)?.seq);
  });
});

test('math.eventlog.rewind-bounds：越界回卷必须抛错（fail-closed）', () => {
  property('事件日志回卷边界', 0xe003, 100, (random) => {
    const log = new AppendOnlyEventLog();
    const size = random.int(0, 10);
    for (let index = 0; index < size; index += 1) log.append(eventOf(index + 1));
    for (const bad of [-1, size + 1, size + 0.5, Number.NaN]) {
      assert.throws(() => log.rewindTo(bad));
    }
  });
});
