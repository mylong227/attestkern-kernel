/**
 * 覆盖补测（同目录其余 unc>5 文件 · 第五批 · 签名/证书/审计链）：
 *  - `envelopeSignature.ts`：alg 标签被改 / 信任根缺 kid / 验签异常三条 fail-closed；
 *  - `executionCertificates.ts`：构造期跨会话/缺会话，复核期形状/回执绑定/验签异常；
 *  - `auditBundle/auditBundles.ts`：非对象输入；
 *  - `auditRecorder.ts`：畸形审计载荷与断链在 fromSink 时抛 AuditChainError。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { test } from 'vitest';

import { EnvelopeSignature } from '../../../../src/kernel/receipts/envelopeSignature.ts';
import { ExecutionCertificates } from '../../../../src/kernel/receipts/executionCertificate/executionCertificates.ts';
import { EventMerkle } from '../../../../src/kernel/receipts/eventMerkle.ts';
import { AuditBundles } from '../../../../src/kernel/receipts/auditBundle/auditBundles.ts';
import { AuditRecorder, AuditChainError } from '../../../../src/kernel/receipts/auditRecorder.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AuditEventPayload } from '../../../../src/contracts/ports/receipts/auditRecord/auditEventPayload.ts';
import type { AuditEventSink } from '../../../../src/contracts/ports/receipts/auditRecord/auditEventSink.ts';

/** 造会话事件。 */
const eventOf = (sessionId: string, seq: number): SessionEvent => ({
  id: `${sessionId}-${String(seq)}`,
  type: 'user',
  sessionId,
  timestamp: '2026-12-06T00:00:00.000Z',
  seq,
  payload: { content: `c-${String(seq)}` },
});

const codeOf = (verdict: unknown): string => (verdict as { readonly code?: string }).code ?? '';
const detailOf = (verdict: unknown): string => (verdict as { readonly detail?: string }).detail ?? '';

test('EnvelopeSignature.verify：alg 被改 / 缺 kid / 验签异常都 fail-closed', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signature = await EnvelopeSignature.sign({ a: 1 }, {
    kid: 'kid-1',
    alg: 'EdDSA',
    sign: async (bytes) => cryptoSign(null, bytes, privateKey),
  });
  const rawPublic = publicKey.export({ type: 'spki', format: 'pem' });

  assert.equal(EnvelopeSignature.verify({ a: 1 }, signature, { 'kid-1': rawPublic }).ok, true);

  const wrongAlg = EnvelopeSignature.verify(
    { a: 1 },
    { ...signature, alg: 'ES256' },
    { 'kid-1': rawPublic },
  );
  assert.equal(wrongAlg.ok, false);
  assert.equal(codeOf(wrongAlg), 'SIGNATURE_INVALID');
  assert.match(detailOf(wrongAlg), /不是 EdDSA/u);

  const noKid = EnvelopeSignature.verify({ a: 1 }, signature, {});
  assert.equal(codeOf(noKid), 'UNPROVEN_ORIGIN');

  // 非法公钥材料：verifyMaterial 内部 catch 归 false（不是异常）⇒ 仍是 SIGNATURE_INVALID。
  const badMaterial = EnvelopeSignature.verify({ a: 1 }, signature, { 'kid-1': 'not-a-key' });
  assert.equal(codeOf(badMaterial), 'SIGNATURE_INVALID');
  // 不可规范化的载荷让 signedBytesOf 抛错 ⇒ 验签异常分支。
  const unserializable = EnvelopeSignature.verify({ a: 1n } as never, signature, { 'kid-1': rawPublic });
  assert.equal(codeOf(unserializable), 'SIGNATURE_INVALID');
  assert.match(detailOf(unserializable), /验签异常/u);

  const tampered = EnvelopeSignature.verify({ a: 2 }, signature, { 'kid-1': rawPublic });
  assert.equal(codeOf(tampered), 'SIGNATURE_INVALID');
  assert.equal(EnvelopeSignature.digest({ a: 1 }).length, 64);
  assert.notEqual(EnvelopeSignature.signedBytesOf({ a: 1 }, signature).length, 0);
});

test('ExecutionCertificates.build：跨会话 / 空流缺 sessionId / 显式覆盖不一致', () => {
  assert.throws(
    () => ExecutionCertificates.build({ events: [eventOf('a', 1), eventOf('b', 2)] }),
    /跨会话事件/u,
  );
  assert.throws(
    () => ExecutionCertificates.build({ events: [] }),
    /必须显式给 sessionId/u,
  );
  assert.throws(
    () => ExecutionCertificates.build({ events: [eventOf('a', 1)], sessionId: 'b' }),
    /跨会话事件/u,
  );
  const empty = ExecutionCertificates.build({ events: [], sessionId: 'only-session' });
  assert.equal(empty.eventCount, 0);
});

test('ExecutionCertificates.verify：形状非法 / 回执绑定不符 / 验签失败与异常', async () => {
  const events = [eventOf('a', 1), eventOf('a', 2)];
  const certificate = ExecutionCertificates.build({
    events,
    issuedAt: '2026-12-06T00:00:00.000Z',
  });

  const malformed = ExecutionCertificates.verify(events, { version: 9 } as never);
  assert.equal(malformed.ok, false);
  assert.equal(malformed.problems[0]?.code, 'MALFORMED_CERTIFICATE');

  const boundCertificate = ExecutionCertificates.build({
    events,
    receipt: { issuerId: 'issuer-x', receiptCount: 2, tailHash: 'a'.repeat(64) },
  });
  const mismatch = ExecutionCertificates.verify(events, boundCertificate, {
    receipt: { issuerId: 'issuer-x', receiptCount: 2, tailHash: 'b'.repeat(64) },
  });
  assert.ok(mismatch.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'));
  const merkleMismatch = ExecutionCertificates.verify(events, boundCertificate, {
    receipt: {
      issuerId: 'issuer-x',
      receiptCount: 2,
      tailHash: 'a'.repeat(64),
      merkleRoot: 'c'.repeat(64),
    },
  });
  assert.ok(merkleMismatch.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'));

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signed = await ExecutionCertificates.sign(certificate, {
    kid: 'kid-cert',
    alg: 'EdDSA',
    sign: async (bytes) => cryptoSign(null, bytes, privateKey),
  });
  const rawPublic = publicKey.export({ type: 'spki', format: 'pem' });
  const verified = ExecutionCertificates.verify(events, signed, {
    trustStore: { 'kid-cert': rawPublic },
  });
  assert.equal(verified.ok, true, JSON.stringify(verified.problems));
  assert.equal(verified.signatureChecked, true);

  const tampered = ExecutionCertificates.verify(events, {
    certificate: { ...certificate, eventCount: 3 },
    signature: signed.signature,
  }, { trustStore: { 'kid-cert': rawPublic } });
  assert.ok(tampered.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));

  const brokenMaterial = ExecutionCertificates.verify(events, signed, {
    trustStore: { 'kid-cert': 'not-a-key' },
  });
  assert.ok(
    brokenMaterial.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'),
    '非法公钥材料由 verifyMaterial 归 false ⇒ SIGNATURE_INVALID（不抛异常）',
  );
});

test('ExecutionCertificates：单事件溯源与工具面摘要', () => {
  const events = [eventOf('a', 1), eventOf('a', 2)];
  const certificate = ExecutionCertificates.build({ events });
  const proof = EventMerkle.proveEvent(events, 0);
  assert.equal(ExecutionCertificates.verifyEventInclusion(certificate, events[0]!, proof), true);
  assert.equal(
    ExecutionCertificates.verifyEventInclusion(certificate, eventOf('b', 1), proof),
    false,
    '跨会话事件不通过',
  );
  const digest = ExecutionCertificates.digestOf([
    { name: 'b', description: 'second', parameters: { type: 'object', properties: {} } },
    { name: 'a', description: 'first', parameters: { type: 'object', properties: {} } },
  ]);
  assert.equal(digest.length, 64);
  assert.equal(
    digest,
    ExecutionCertificates.digestOf([
      { name: 'a', description: 'first', parameters: { type: 'object', properties: {} } },
      { name: 'b', description: 'second', parameters: { type: 'object', properties: {} } },
    ]),
    '工具面摘要必须与顺序无关',
  );
});

test('AuditBundles.verify：非对象输入如实 MALFORMED_BUNDLE', () => {
  for (const value of [null, undefined, 42, 'text']) {
    const verdict = AuditBundles.verify(value as never);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.problems[0]?.code, 'MALFORMED_BUNDLE');
    assert.equal(verdict.signatureChecked, false);
    assert.equal(verdict.commitmentChecked, false);
  }
});

/** 事件汇替身：直接返回给定事件。 */
const sinkOf = (events: readonly SessionEvent[]): AuditEventSink =>
  ({
    allEvents: () => events,
    audit: () => undefined,
  }) as unknown as AuditEventSink;

/** 造一条 audit 事件。 */
const auditEventOf = (payload: unknown): SessionEvent => ({
  id: 'audit-1',
  type: 'audit',
  sessionId: 'sess-audit',
  timestamp: '2026-12-06T00:00:00.000Z',
  seq: 1,
  payload: payload as SessionEvent['payload'],
});

test('AuditRecorder.fromSink：畸形审计载荷与断链都抛 AuditChainError', () => {
  assert.throws(
    () => AuditRecorder.fromSink(sinkOf([auditEventOf({ record: 1, prevHash: null })])),
    (error: unknown) => error instanceof AuditChainError && /malformed audit payload/u.test(error.message),
  );
  assert.throws(
    () =>
      AuditRecorder.fromSink(
        sinkOf([
          auditEventOf({
            record: { kind: 'heartbeat', at: 'x' },
            prevHash: 'f'.repeat(64),
            hash: 'a'.repeat(64),
          }),
        ]),
      ),
    (error: unknown) => error instanceof AuditChainError && /prevHash mismatch/u.test(error.message),
  );

  const good: AuditEventPayload = { record: { kind: 'heartbeat', at: '2026-12-06T00:00:00.000Z' }, prevHash: null, hash: '' };
  const hash = AuditRecorder.hashOf(null, good.record);
  const recorder = AuditRecorder.fromSink(
    sinkOf([auditEventOf({ ...good, hash })]),
  );
  assert.equal(recorder.records().length, 1);
  assert.throws(
    () =>
      AuditRecorder.fromSink(
        sinkOf([auditEventOf({ ...good, prevHash: null, hash: 'd'.repeat(64) })]),
      ),
    (error: unknown) => error instanceof AuditChainError && /hash mismatch/u.test(error.message),
  );
});




