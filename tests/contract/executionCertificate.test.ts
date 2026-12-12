/**
 * 契约测试：执行证书（proof-carrying execution，M14）。
 *
 * 钉死四件事：
 *  1. 事件流 Merkle 根绑定**内容、顺序、条数**；篡改/删改/换序必被离线检出；
 *  2. 证书与回执链尾绑定：两边不是同一次运行即拒绝；
 *  3. 签名证书可凭信任根离线验签；无信任根如实标 `UNPROVEN_ORIGIN`（没查≠通过）；
 *  4. 单条事件包含证明可在**不交出整份日志**的情况下证明归属。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { JoseReceiptSigner, ReceiptChain, type SessionEvent } from '../../src/index.ts';
import {
  EventMerkle,
  ExecutionCertificates,
} from '../../src/receipts.ts';

const eventOf = (seq: number, content: string, sessionId = 'sess-cert'): SessionEvent => {
  return {
    id: `e${String(seq)}`,
    type: seq % 2 === 0 ? 'assistant' : 'user',
    sessionId,
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload: { content },
  };
}

const eventsOf = (count: number, sessionId = 'sess-cert'): SessionEvent[] => {
  return Array.from({ length: count }, (_, index) =>
    eventOf(index + 1, `msg-${String(index + 1)}`, sessionId),
  );
}

test('m14-certificate-root：内容/顺序/条数任一变化都改变根并被检出', () => {
  const events = eventsOf(5);
  const certificate = ExecutionCertificates.build({
    events,
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  assert.equal(ExecutionCertificates.verify(events, certificate).ok, true);

  const tampered = events.map((event, index) =>
    index === 2 ? { ...event, payload: { content: 'evil' } } : event,
  );
  const tamperVerdict = ExecutionCertificates.verify(tampered, certificate);
  assert.equal(tamperVerdict.ok, false);
  assert.ok(tamperVerdict.problems.some((problem) => problem.code === 'EVENT_ROOT_MISMATCH'));

  const reordered = [events[0]!, events[2]!, events[1]!, ...events.slice(3)];
  assert.equal(ExecutionCertificates.verify(reordered, certificate).ok, false);

  const truncated = events.slice(0, -1);
  const truncVerdict = ExecutionCertificates.verify(truncated, certificate);
  assert.equal(truncVerdict.ok, false);
  assert.ok(truncVerdict.problems.some((problem) => problem.code === 'EVENT_COUNT_MISMATCH'));

  const wrongSession = events.map((event) => ({ ...event, sessionId: 'other' }));
  assert.ok(
    ExecutionCertificates.verify(wrongSession, certificate).problems.some(
      (problem) => problem.code === 'SESSION_MISMATCH',
    ),
  );
});

test('m14-certificate-signature：签名可离线验，篡改证书必红，无信任根如实标未证明', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'cert-kid' });
  const trustStore = { 'cert-kid': signer.publicSpki() };
  const events = eventsOf(6);
  const certificate = ExecutionCertificates.build({
    events,
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  const signed = await ExecutionCertificates.sign(certificate, signer);
  assert.equal(ExecutionCertificates.verify(events, signed, { trustStore }).ok, true);
  assert.ok(
    ExecutionCertificates.verify(events, signed).problems.some(
      (problem) => problem.code === 'UNPROVEN_ORIGIN',
    ),
    '无信任根不得当作通过',
  );

  const forged = {
    certificate: { ...certificate, eventCount: certificate.eventCount + 1 },
    signature: signed.signature,
  };
  const forgedVerdict = ExecutionCertificates.verify(events, forged, { trustStore });
  assert.equal(forgedVerdict.ok, false);
  assert.ok(forgedVerdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('m14-certificate-receipt-binding：证书与回执链尾必须同源', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'chain-kid' });
  const trustStore = { 'chain-kid': signer.publicSpki() };
  const chain = new ReceiptChain({ issuerId: 'issuer-cert', signer });
  const events = eventsOf(4);
  for (let index = 0; index < events.length; index += 1) {
    await chain.append({
      sessionId: events[index]!.sessionId,
      action: { kind: 'checkpoint', label: `e${String(index)}`, eventCount: index },
    });
  }
  const binding = {
    issuerId: 'issuer-cert',
    receiptCount: chain.export().length,
    tailHash: ReceiptChain.hashOf(chain.export().at(-1)!.payload),
  };
  const certificate = ExecutionCertificates.build({
    events,
    receipt: binding,
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  const signed = await ExecutionCertificates.sign(certificate, signer);
  assert.equal(
    ExecutionCertificates.verify(events, signed, { trustStore, receipt: binding }).ok,
    true,
    '信任根 + 期望回执绑定一致时应通过',
  );
  const mismatched = ExecutionCertificates.verify(events, signed, {
    trustStore,
    receipt: { ...binding, tailHash: '0'.repeat(64) },
  });
  assert.equal(mismatched.ok, false);
  assert.ok(mismatched.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'));
});

test('m14-certificate-inclusion：单条事件包含证明（无需整份日志）', () => {
  const events = eventsOf(7);
  const certificate = ExecutionCertificates.build({
    events,
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  for (let index = 0; index < events.length; index += 1) {
    const proof = EventMerkle.proveEvent(events, index);
    assert.equal(EventMerkle.verifyInclusion(EventMerkle.leafHash(events[index]!), proof), true);
    assert.equal(ExecutionCertificates.verifyEventInclusion(certificate, events[index]!, proof), true);
  }
  const foreign = eventOf(99, 'foreign');
  const proof = EventMerkle.proveEvent(events, 0);
  assert.equal(ExecutionCertificates.verifyEventInclusion(certificate, foreign, proof), false);
});

test('m14-certificate-empty：空流有固定根且必须显式 sessionId', () => {
  assert.equal(EventMerkle.build([]).root, EventMerkle.EMPTY_ROOT);
  assert.throws(() => ExecutionCertificates.build({ events: [] }), /必须显式给 sessionId/);
  const certificate = ExecutionCertificates.build({
    events: [],
    sessionId: 'empty',
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  assert.equal(certificate.eventCount, 0);
  assert.equal(ExecutionCertificates.verify([], certificate).ok, true);
  assert.equal(ExecutionCertificates.verify([], certificate).signatureChecked, false, '未签名证书不得自称已验');
});

test('m14-certificate-signatureChecked：只有「有签名且有信任根」才算检查过', async () => {
  const events = eventsOf(3);
  const certificate = ExecutionCertificates.build({
    events,
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  const signer = await JoseReceiptSigner.create({ kid: 'cert-kid' });
  const signed = await ExecutionCertificates.sign(certificate, signer);
  assert.equal(ExecutionCertificates.verify(events, signed).signatureChecked, false, '无信任根 = 没查');
  assert.equal(
    ExecutionCertificates.verify(events, signed, { trustStore: { 'cert-kid': signer.publicSpki() } }).signatureChecked,
    true,
  );
});

test('CR2 M3：算法标签非 EdDSA 的证书不得被验过', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'cert-alg' });
  const events = eventsOf(2);
  const certificate = ExecutionCertificates.build({ events, issuedAt: '2026-11-06T00:00:00.000Z' });
  const signed = await ExecutionCertificates.sign(certificate, signer);
  const relabeled = { certificate, signature: { ...signed.signature, alg: 'ES256' as const } };
  const verdict = ExecutionCertificates.verify(events, relabeled, {
    trustStore: { 'cert-alg': signer.publicSpki() },
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('CR2 M12：调用方给出绑定期望、证书未绑定时必须判红', () => {
  const events = eventsOf(2);
  const certificate = ExecutionCertificates.build({ events, issuedAt: '2026-11-06T00:00:00.000Z' });
  const verdict = ExecutionCertificates.verify(events, certificate, {
    receipt: { issuerId: 'issuer', receiptCount: 1, tailHash: '0'.repeat(64) },
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'));
});
