import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signSync, verify as verifySync } from 'node:crypto';
import { test } from 'vitest';
import { EvidenceEnvelopeBuilder } from '../../src/kernel/receipts/evidence/evidenceEnvelopeBuilder.ts';
import { EvidenceVerifier } from '../../src/kernel/receipts/evidence/evidenceVerifier.ts';
import { WitnessThreshold } from '../../src/kernel/receipts/witness/witnessThreshold.ts';

const pair = generateKeyPairSync('ed25519');
const sign = (bytes: Uint8Array): Uint8Array => signSync(null, bytes, pair.privateKey);
const verify = (signerId: string, bytes: Uint8Array, sig: Uint8Array): boolean =>
  signerId === 'gateway-1' && verifySync(null, bytes, pair.publicKey, sig);
const statement = { subject: 'tool-call:edit:1', predicate: { decision: 'allow', policyDigest: 'a'.repeat(64) } };
const anchor = { kind: 'rekor' as const, value: 'abcd', anchoredAt: '2026-12-15T00:00:00Z' };
const anchorVerifier = (candidate: { readonly kind: string; readonly value: string }, payloadHash: string): boolean =>
  candidate.kind === 'rekor' && candidate.value === 'abcd' && /^[a-f0-9]{64}$/u.test(payloadHash);
const strictPolicy = { requireAnchor: true, trustedSigners: ['gateway-1'] };

test('EvidenceEnvelopeBuilder + EvidenceVerifier：合法信封离线验证通过', () => {
  const envelope = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 'application/vnd.in-toto+json', signerId: 'gateway-1', sign, anchors: [anchor],
  });
  assert.ok(envelope);
  assert.equal(envelope.version, 1);
  const verdict = EvidenceVerifier.verify(envelope, verify, strictPolicy, anchorVerifier);
  assert.equal(verdict.valid, true);
  assert.deepEqual(verdict.reasons, []);
  assert.equal(verdict.hashMatches, true);
  assert.equal(verdict.signatureValid, true);
  assert.equal(verdict.anchorPresent, true);
  assert.equal(verdict.anchorVerified, true);
  const pae = Buffer.from(EvidenceEnvelopeBuilder.signingBytes(envelope.payloadType, envelope.payload)).toString('utf8');
  assert.match(pae, /^DSSEv1 \d+ application\/vnd\.in-toto\+json \d+ \{/u);
});

test('EvidenceVerifier：篡改 payload / 签名 / 主体 / 缺锚均 fail-closed', () => {
  const envelope = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 'application/vnd.in-toto+json', signerId: 'gateway-1', sign, anchors: [anchor],
  });
  assert.ok(envelope);
  // 篡改 payload（哈希不再匹配）。
  assert.equal(EvidenceVerifier.verify({ ...envelope, payload: '{}' }, verify, strictPolicy, anchorVerifier).valid, false);
  // 篡改签名。
  assert.equal(EvidenceVerifier.verify({ ...envelope, signature: '00'.repeat(64) }, verify, strictPolicy, anchorVerifier).valid, false);
  // 不受信主体。
  assert.equal(
    EvidenceVerifier.verify(envelope, verify, { requireAnchor: false, trustedSigners: ['other'] }, anchorVerifier).valid,
    false,
  );
  // 缺锚：严格策略拒绝，宽松策略放行。
  const noAnchor = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 'application/vnd.in-toto+json', signerId: 'gateway-1', sign,
  });
  assert.ok(noAnchor);
  assert.equal(EvidenceVerifier.verify(noAnchor, verify, strictPolicy).reasons.includes('MISSING_ANCHOR'), true);
  assert.equal(EvidenceVerifier.verify(noAnchor, verify, { requireAnchor: false, trustedSigners: [] }).valid, true);
  // 空信封 / 缺信封。
  assert.equal(EvidenceVerifier.verify(null, verify).valid, false);
});

test('EvidenceVerifier：假锚、缺锚验证器和畸形外部输入全部 fail-closed', () => {
  const envelope = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 'application/vnd.in-toto+json', signerId: 'gateway-1', sign, anchors: [anchor],
  });
  assert.ok(envelope);
  const noVerifier = EvidenceVerifier.verify(envelope, verify, strictPolicy);
  assert.equal(noVerifier.valid, false);
  assert.ok(noVerifier.reasons.includes('ANCHOR_VERIFIER_MISSING'));
  const fake = EvidenceVerifier.verify(envelope, verify, strictPolicy, () => false);
  assert.equal(fake.valid, false);
  assert.ok(fake.reasons.includes('ANCHOR_INVALID'));
  assert.equal(fake.anchorVerified, false);
  const badDate = EvidenceVerifier.verify(
    { ...envelope, anchors: [{ ...anchor, anchoredAt: 'not-a-date' }] },
    verify,
    strictPolicy,
    anchorVerifier,
  );
  assert.equal(badDate.valid, false);
  assert.ok(badDate.reasons.includes('ANCHOR_INVALID'));
  const malformed = EvidenceVerifier.verify({ ...envelope, anchors: null }, verify, strictPolicy, anchorVerifier);
  assert.equal(malformed.valid, false);
  assert.ok(malformed.reasons.includes('MALFORMED_ENVELOPE'));
});

test('EvidenceEnvelopeBuilder：非法 statement / 空签名 fail-closed 返回 null', () => {
  const bad = EvidenceEnvelopeBuilder.seal({
    statement: { x: Number.NaN }, payloadType: 't', signerId: 's', sign,
  });
  assert.equal(bad, null);
  const emptySig = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 't', signerId: 's', sign: () => new Uint8Array(),
  });
  assert.equal(emptySig, null);
  assert.equal(EvidenceEnvelopeBuilder.seal({ statement, payloadType: ' ', signerId: 's', sign }), null);
  assert.equal(EvidenceEnvelopeBuilder.seal({ statement, payloadType: 't', signerId: ' ', sign }), null);
});

test('EvidenceVerifier：空身份与回调抛错一律 fail-closed', () => {
  const envelope = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 'application/vnd.in-toto+json', signerId: 'gateway-1', sign, anchors: [anchor],
  });
  assert.ok(envelope);
  assert.equal(EvidenceVerifier.verify({ ...envelope, payloadType: ' ' }, verify, strictPolicy, anchorVerifier).valid, false);
  assert.equal(EvidenceVerifier.verify({ ...envelope, signerId: ' ' }, verify, strictPolicy, anchorVerifier).valid, false);
  assert.equal(
    EvidenceVerifier.verify(envelope, () => { throw new Error('verify boom'); }, strictPolicy, anchorVerifier).valid,
    false,
  );
  const anchorThrows = EvidenceVerifier.verify(
    envelope,
    verify,
    strictPolicy,
    () => { throw new Error('anchor boom'); },
  );
  assert.equal(anchorThrows.valid, false);
  assert.ok(anchorThrows.reasons.includes('ANCHOR_INVALID'));
});

test('EvidenceVerifier：坏版本 / 非法 hex 签名 fail-closed', () => {
  const envelope = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 't', signerId: 's', sign, anchors: [anchor],
  });
  assert.ok(envelope);
  const badVersion = EvidenceVerifier.verify({ ...envelope, version: 2 as 1 }, verify, strictPolicy, anchorVerifier);
  assert.equal(badVersion.valid, false);
  assert.equal(badVersion.reasons.includes('BAD_VERSION'), true);
  // 奇数长度 hex → signatureBytes 返回 null → BAD_SIGNATURE（fail-closed）。
  const oddHex = EvidenceVerifier.verify({ ...envelope, signature: 'abc' }, verify, strictPolicy, anchorVerifier);
  assert.equal(oddHex.reasons.includes('BAD_SIGNATURE'), true);
});

test('WitnessThreshold：2k-n>f 阈值与最小法定人数', () => {
  // 5-of-7：2*5-7=3>2，容忍 2 个作恶。
  assert.equal(WitnessThreshold.tolerates(7, 5, 2), true);
  assert.equal(WitnessThreshold.tolerates(7, 5, 3), false);
  assert.equal(WitnessThreshold.tolerates(3, 2, 0), true);
  assert.equal(WitnessThreshold.minimumQuorum(7, 2), 5);
  assert.equal(WitnessThreshold.tolerates(7, 3, 1), false); // 非法参数（k<最小）不升级。
  // minimumQuorum 的非法入参 fail-closed。
  assert.equal(WitnessThreshold.minimumQuorum(0, 0), 1);
  assert.equal(WitnessThreshold.minimumQuorum(7, -1), 8);
  assert.equal(WitnessThreshold.tolerates(0, 0, 0), false);
  assert.equal(WitnessThreshold.tolerates(7, 5, 7), false);
});
