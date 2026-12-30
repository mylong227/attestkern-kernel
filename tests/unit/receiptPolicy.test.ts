/**
 * 回执策略判据（2026-11-08 闭环）：retention / counterparty binding / witness quorum。
 */
import assert from 'node:assert/strict';
import { sign as cryptoSign } from 'node:crypto';
import { test } from 'vitest';

import { Jcs, ReceiptChain, ReceiptPolicy } from '../../src/receipts.ts';
import type { AuditPack } from '../../src/contracts/ports/receipts/auditPack.ts';
import type { ReceiptPayload } from '../../src/contracts/ports/receipts/receiptPayload.ts';
import { TestX509 } from './rfc3161CertificateFixture.ts';
import { TstFixture } from './rfc3161Fixture.ts';

/** 构造一条最小回执载荷。 */
const payloadOf = (extra: Partial<ReceiptPayload> = {}): ReceiptPayload => ({
  receiptId: 'receipt-policy',
  issuerId: 'issuer-policy',
  sessionId: 'session-policy',
  seq: 1,
  timestamp: '2026-11-08T00:00:00.000Z',
  previousReceiptHash: ReceiptChain.GENESIS,
  action: { kind: 'checkpoint', label: 'test', eventCount: 1 },
  ...extra,
});

/** 把载荷包成审计包（无锚/无签名）。 */
const packOf = (payload: ReceiptPayload): AuditPack => ({
  issuerId: payload.issuerId,
  exportedAt: '2026-11-08T00:00:00.000Z',
  receipts: [{ payload, signature: null, anchors: [] }],
});

test('回执复核拒绝非日期时钟与类型错误的见证人配置', () => {
  const pack = packOf(payloadOf());
  const invalidNow = ReceiptPolicy.verify(pack, undefined, undefined, { now: 'today' as never });
  assert.ok(invalidNow.problems.some((issue) => issue.code === 'RECEIPT_POLICY_INVALID'));
  for (const witnessQuorum of [
    { threshold: 1, trusts: {} },
    { threshold: '1', trusts: [] },
    { threshold: 1, trusts: [{}], faulty: 0.5 },
  ]) {
    const checked = ReceiptPolicy.verify(pack, undefined, undefined, { witnessQuorum: witnessQuorum as never });
    assert.ok(checked.problems.some((issue) => issue.code === 'WITNESS_QUORUM_UNSAFE'));
  }
});

test('receipt-policy-retention：未来保留期通过；过期/缺失按 prompt 失败', () => {
  const future = packOf(payloadOf({ retentionUntil: '2027-01-01T00:00:00.000Z' }));
  const ok = ReceiptPolicy.verify(future, undefined, undefined, {
    now: new Date('2026-11-08T00:00:00.000Z'),
    requireRetention: true,
  });
  assert.ok(!ok.problems.some((problem) => problem.code === 'RETENTION_EXPIRED'));

  const expired = packOf(payloadOf({ retentionUntil: '2026-01-01T00:00:00.000Z' }));
  const bad = ReceiptPolicy.verify(expired, undefined, undefined, {
    now: new Date('2026-11-08T00:00:00.000Z'),
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((problem) => problem.code === 'RETENTION_EXPIRED'));

  const missing = packOf(payloadOf());
  const missingResult = ReceiptPolicy.verify(missing, undefined, undefined, {
    requireRetention: true,
  });
  assert.ok(missingResult.problems.some((problem) => problem.code === 'RETENTION_EXPIRED'));
});

test('receipt-policy-counterparty：envelopeHash 不符 ⇒ COUNTERPARTY_MISMATCH', () => {
  const pack = packOf(
    payloadOf({ counterpartyBinding: { envelopeHash: 'a'.repeat(64) } }),
  );
  const ok = ReceiptPolicy.verify(pack, undefined, undefined, {
    expectedCounterpartyEnvelopeHash: 'a'.repeat(64),
  });
  assert.ok(!ok.problems.some((problem) => problem.code === 'COUNTERPARTY_MISMATCH'));
  const bad = ReceiptPolicy.verify(pack, undefined, undefined, {
    expectedCounterpartyEnvelopeHash: 'b'.repeat(64),
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((problem) => problem.code === 'COUNTERPARTY_MISMATCH'));
});

test('receipt-policy-witness：无锚 ⇒ quorum 未达；真实 TSA 令牌 ⇒ 达标', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const secondLeaf = TestX509.selfSigned({ commonName: 'TSA-2', serial: 43 });
  const payload = payloadOf();
  const payloadBytes = Buffer.from(Jcs.serialize(payload), 'utf8');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payloadBytes),
  });
  const token = TstFixture.token({
    eContent,
    signature: cryptoSign('sha256', eContent, leaf.keys.privateKey),
  }).toString('base64');
  const secondEContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payloadBytes),
  });
  const secondToken = TstFixture.token({
    eContent: secondEContent,
    signature: cryptoSign('sha256', secondEContent, secondLeaf.keys.privateKey),
  }).toString('base64');
  const trust = { kind: 'certificate' as const, certificatePem: leaf.pem };
  const secondTrust = { kind: 'certificate' as const, certificatePem: secondLeaf.pem };

  const without = ReceiptPolicy.verify(packOf(payload), undefined, undefined, {
    witnessQuorum: { threshold: 1, trusts: [trust] },
  });
  assert.equal(without.ok, false);
  assert.ok(without.problems.some((problem) => problem.code === 'WITNESS_QUORUM_NOT_MET'));

  // 旧外部回执可能缺少 anchors 字段。缺失不能被解读成满足见证要求。
  const legacy = ReceiptPolicy.verify({
    ...packOf(payload), receipts: [{ payload, signature: null } as never],
  }, undefined, undefined, { witnessQuorum: { threshold: 1, trusts: [trust] } });
  assert.equal(legacy.ok, false);
  assert.ok(legacy.problems.some(problem => problem.code === 'WITNESS_QUORUM_NOT_MET'));

  const witnessedPack: AuditPack = {
    issuerId: payload.issuerId,
    exportedAt: payload.timestamp,
    receipts: [
      {
        payload,
        signature: null,
        anchors: [{ kind: 'rfc3161', anchoredAt: payload.timestamp, token }],
      },
    ],
  };
  const withWitness = ReceiptPolicy.verify(
    witnessedPack,
    undefined,
    undefined,
    { witnessQuorum: { threshold: 1, trusts: [trust] } },
  );
  assert.ok(
    !withWitness.problems.some((problem) => problem.code === 'WITNESS_QUORUM_NOT_MET'),
    JSON.stringify(withWitness.problems),
  );

  const twoOfTwoPack: AuditPack = {
    ...witnessedPack,
    receipts: [{
      ...witnessedPack.receipts[0]!,
      anchors: [
        { kind: 'rfc3161', anchoredAt: payload.timestamp, token },
        { kind: 'rfc3161', anchoredAt: payload.timestamp, token: secondToken },
      ],
    }],
  };
  const twoOfTwo = ReceiptPolicy.verify(twoOfTwoPack, undefined, undefined, {
    witnessQuorum: { threshold: 2, faulty: 0, trusts: [trust, secondTrust] },
  });
  assert.equal(twoOfTwo.ok, true, JSON.stringify(twoOfTwo.problems));

  const unsafeThreshold = ReceiptPolicy.verify(twoOfTwoPack, undefined, undefined, {
    witnessQuorum: { threshold: 1, faulty: 0, trusts: [trust, secondTrust] },
  });
  assert.equal(unsafeThreshold.ok, false);
  assert.ok(unsafeThreshold.problems.some((problem) => problem.code === 'WITNESS_QUORUM_UNSAFE'));

  const beyondTrusts = ReceiptPolicy.verify(witnessedPack, undefined, undefined, {
    witnessQuorum: { threshold: 2, trusts: [trust] },
  });
  assert.ok(beyondTrusts.problems.some((problem) => problem.code === 'WITNESS_QUORUM_UNSAFE'));

  const malformedQuorum = ReceiptPolicy.verify(witnessedPack, undefined, undefined, {
    witnessQuorum: null as never,
  });
  assert.ok(malformedQuorum.problems.some((problem) => problem.code === 'WITNESS_QUORUM_UNSAFE'));
  assert.equal(ReceiptPolicy.verify(null as never).ok, false);

  const invalidOptions = ReceiptPolicy.verify(witnessedPack, undefined, undefined, null as never);
  assert.equal(invalidOptions.ok, false);
  assert.ok(invalidOptions.problems.some((problem) => problem.code === 'RECEIPT_POLICY_INVALID'));
  const invalidNow = ReceiptPolicy.verify(witnessedPack, undefined, undefined, {
    now: new Date('invalid'),
  });
  assert.equal(invalidNow.ok, false);
  assert.ok(invalidNow.problems.some((problem) => problem.code === 'RECEIPT_POLICY_INVALID'));
});
