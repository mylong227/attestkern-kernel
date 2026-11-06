/**
 * 属性判据：执行证书 / Merkle 完整性（M14）。
 *
 * 对任意事件流断言：根是内容+顺序+条数的函数；任一单点改动都改变根；
 * 每条事件的包含证明都能通过，伪造证明不能。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/index.ts';
import {
  buildEventMerkle,
  buildExecutionCertificate,
  eventLeafHash,
  proveEventInclusion,
  verifyEventInclusion,
  verifyExecutionCertificate,
  verifyInclusion,
} from '../../src/receipts.ts';
import { property } from './harness.ts';

const eventOf = (seq: number, content: string): SessionEvent => {
  return {
    id: `e${String(seq)}`,
    type: seq % 2 === 0 ? 'assistant' : 'user',
    sessionId: 'prop-cert',
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload: { content },
  };
}

const eventsOf = (random: { int(min: number, max: number): number }): SessionEvent[] => {
  const count = random.int(0, 24);
  return Array.from({ length: count }, (_, index) => eventOf(index + 1, `m-${String(index)}`));
}

test('math.merkle.deterministic：同事件流同根，单点改动必变', () => {
  property('Merkle 确定性', 0x8e01, 100, (random) => {
    const events = eventsOf(random);
    const first = buildEventMerkle(events).root;
    assert.equal(buildEventMerkle([...events]).root, first);
    if (events.length === 0) return;
    const index = random.int(0, events.length - 1);
    const tampered = events.map((event, at) =>
      at === index ? { ...event, payload: { content: `${String(at)}-evil` } } : event,
    );
    assert.notEqual(buildEventMerkle(tampered).root, first);
  });
});

test('math.merkle.order：事件顺序是根的一部分', () => {
  property('Merkle 顺序敏感', 0x8e02, 80, (random) => {
    const events = eventsOf(random);
    if (events.length < 2) return;
    const index = random.int(0, events.length - 2);
    const swapped = [...events];
    [swapped[index], swapped[index + 1]] = [swapped[index + 1]!, swapped[index]!];
    assert.notEqual(buildEventMerkle(swapped).root, buildEventMerkle(events).root);
  });
});

test('math.merkle.inclusion：每条事件都有可验证的包含证明', () => {
  property('Merkle 包含证明', 0x8e03, 80, (random) => {
    const events = eventsOf(random);
    if (events.length === 0) return;
    for (let index = 0; index < events.length; index += 1) {
      const proof = proveEventInclusion(events, index);
      assert.equal(verifyInclusion(eventLeafHash(events[index]!), proof), true);
    }
  });
});

test('math.certificate.verify：随机事件流证书可通过，篡改任一事件被拒', () => {
  property('执行证书复核', 0x8e04, 80, (random) => {
    const events = eventsOf(random);
    const certificate = buildExecutionCertificate({
      events,
      sessionId: events.length === 0 ? 'prop-cert' : undefined,
      issuedAt: '2026-11-06T00:00:00.000Z',
    });
    assert.equal(verifyExecutionCertificate(events, certificate).ok, true);
    if (events.length === 0) return;
    const index = random.int(0, events.length - 1);
    const tampered = events.map((event, at) =>
      at === index ? { ...event, timestamp: '2030-01-01T00:00:00.000Z' } : event,
    );
    assert.equal(verifyExecutionCertificate(tampered, certificate).ok, false);
  });
});

test('math.certificate.inclusion-bind：包含证明不能跨证书复用', () => {
  property('证书包含绑定', 0x8e05, 60, (random) => {
    const events = eventsOf(random);
    if (events.length < 2) return;
    const certificate = buildExecutionCertificate({
      events,
      issuedAt: '2026-11-06T00:00:00.000Z',
    });
    const proof = proveEventInclusion(events, 0);
    const foreign = eventOf(999, 'foreign');
    assert.equal(verifyEventInclusion(certificate, foreign, proof), false);
  });
});
