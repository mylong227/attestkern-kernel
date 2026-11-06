/**
 * 属性判据：回执链并发线性（异步 signer 下任意 N 并发都不分叉）。
 *
 * 这是 M9 修过的 BLOCKER 的**任意规模**版本：旧实现 100 并发判据只测同步路径，
 * 异步 signer 下 8 并发全部分叉。这里随机 N、随机间隔，断言 seq 连续、前驱成链。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ReceiptChain, verifyAuditPack } from '../../src/index.ts';
import { payloadHashOf } from '../../src/receipts.ts';

test('math.receipts.linear：随机并发下 seq 连续且前驱成链', async () => {
  const trials = 15;
  for (let trial = 0; trial < trials; trial += 1) {
    const count = 2 + (trial % 10);
    const chain = new ReceiptChain({
      issuerId: 'prop-issuer',
      signer: {
        kid: 'k',
        alg: 'EdDSA',
        sign: async () => {
          await new Promise((resolve) => setTimeout(resolve, trial % 3));
          return new Uint8Array(64);
        },
      },
    });
    const receipts = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        chain.append({
          sessionId: 's',
          action: {
            kind: 'model_call',
            model: 'mock',
            promptDigest: String(index).padStart(64, '0'),
            ok: true,
          },
        }),
      ),
    );
    assert.deepEqual(
      receipts.map((receipt) => receipt.payload.seq),
      Array.from({ length: count }, (_, index) => index + 1),
    );
    for (let index = 1; index < receipts.length; index += 1) {
      assert.equal(
        receipts[index]?.payload.previousReceiptHash,
        payloadHashOf(receipts[index - 1]!.payload),
      );
    }
    const verdict = verifyAuditPack({
      issuerId: 'prop-issuer',
      exportedAt: '2026-11-06T00:00:00.000Z',
      receipts,
    });
    assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  }
});

test('math.receipts.summary：任意时刻摘要与链尾一致', async () => {
  for (let trial = 0; trial < 20; trial += 1) {
    const chain = new ReceiptChain({ issuerId: 'summary-issuer' });
    const steps = 1 + (trial % 8);
    for (let step = 0; step < steps; step += 1) {
      await chain.append({
        sessionId: 's',
        action: { kind: 'checkpoint', label: `cp-${String(step)}`, eventCount: step },
      });
      const snapshot = chain.summary();
      assert.equal(snapshot.issuerId, 'summary-issuer');
      assert.equal(snapshot.receiptCount, step + 1);
      assert.equal(snapshot.tailHash, chain.tailHash());
      assert.equal(snapshot.tailHash, payloadHashOf(chain.export().at(-1)!.payload));
    }
  }
});
