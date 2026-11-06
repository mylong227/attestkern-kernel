/**
 * 属性判据：选择性披露包（M18）。
 *
 * 对随机事件流 + 随机披露子集断言：最小披露 roundtrip 必过；任一披露事件被改必红；
 * 回执前缀恰裁到最大绑定条数（最小且充分），裁剪过短必红。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ReceiptChain, type SessionEvent } from '../../src/index.ts';
import {
  buildDisclosurePack,
  buildExecutionCertificate,
  eventLeafHash,
  payloadHashOf,
  verifyDisclosurePack,
} from '../../src/receipts.ts';
import { property } from './harness.ts';

const eventOf = (sessionId: string, seq: number, content: string): SessionEvent => {
  return {
    id: `${sessionId}-e${String(seq)}`,
    type: 'system',
    sessionId,
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload: { content },
  };
}

test('math.disclosure.subset：随机子集 roundtrip，篡改任一披露事件必红', () => {
  property('披露包随机子集', 0x18d5, 60, (random) => {
    const count = random.int(1, 12);
    const events = Array.from({ length: count }, (_, index) =>
      eventOf('s', index + 1, random.string(8)),
    );
    const subsetSize = random.int(1, count);
    const pool = events.map((_, index) => index);
    const indices: number[] = [];
    for (let need = subsetSize; need > 0 && pool.length > 0; need -= 1) {
      indices.push(...pool.splice(random.int(0, pool.length - 1), 1));
    }
    const pack = buildDisclosurePack({
      runs: [{ events, indices }],
      exportedAt: '2026-11-06T00:00:00.000Z',
    });
    const verdict = verifyDisclosurePack(pack);
    assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));

    // 最小性：披露条数 == 选取条数，且按升序。
    const disclosed = pack.sessions[0]!.disclosed;
    assert.equal(disclosed.length, indices.length);
    assert.deepEqual(
      disclosed.map((entry) => entry.proof.index),
      [...indices].sort((a, b) => a - b),
    );
    // 每条披露事件的叶子与全流叶子一致（证明源不变式）。
    for (const entry of disclosed) {
      assert.equal(eventLeafHash(entry.event), eventLeafHash(events[entry.proof.index]!));
    }

    // 篡改任一披露事件 → PROOF_INVALID。
    const victim = random.pick(disclosed);
    const tampered = {
      ...pack,
      sessions: pack.sessions.map((session) => ({
        ...session,
        disclosed: session.disclosed.map((entry) =>
          entry.proof.index === victim.proof.index
            ? { ...entry, event: { ...entry.event, payload: { content: 'evil' } } }
            : entry,
        ),
      })),
    };
    const tamperVerdict = verifyDisclosurePack(tampered);
    assert.equal(tamperVerdict.ok, false);
    assert.ok(tamperVerdict.problems.some((problem) => problem.code === 'PROOF_INVALID'));
  });
});

test('math.disclosure.prefix：绑定决定前缀，裁剪过短必红', async () => {
  // 真链一次建成（异步签发在属性循环外）；每试次只随机化「绑定到第几条」。
  const MAX = 10;
  const chain = new ReceiptChain({ issuerId: 'prop-issuer' });
  for (let index = 0; index < MAX; index += 1) {
    await chain.append({
      sessionId: 's',
      action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
    });
  }
  const full = chain.export();
  const events = Array.from({ length: 3 }, (_, index) =>
    eventOf('s', index + 1, `c${String(index)}`),
  );
  property('披露包回执前缀', 0x18e7, 40, (random) => {
    const boundCount = random.int(1, MAX);
    const tail = full[boundCount - 1]!;
    const certificate = buildExecutionCertificate({
      events,
      receipt: {
        issuerId: 'prop-issuer',
        receiptCount: boundCount,
        tailHash: payloadHashOf(tail.payload),
      },
      issuedAt: '2026-11-06T00:00:00.000Z',
    });
    const pack = buildDisclosurePack({
      runs: [{ events, indices: [0], certificate }],
      receipts: full,
      exportedAt: '2026-11-06T00:00:00.000Z',
    });
    // 前缀恰好裁到绑定条数（最小且充分）。
    assert.equal(pack.receipts?.length, boundCount);
    const verdict = verifyDisclosurePack(pack);
    assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));

    // 裁剪过短 → 绑定超出前缀，必红。
    if (boundCount > 1) {
      const overTrimmed = { ...pack, receipts: pack.receipts?.slice(0, boundCount - 1) };
      const trimmed = verifyDisclosurePack(overTrimmed);
      assert.equal(trimmed.ok, false);
      assert.ok(trimmed.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'));
    }
  });
});
