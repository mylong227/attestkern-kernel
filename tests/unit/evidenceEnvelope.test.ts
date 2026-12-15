import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signSync, verify as verifySync } from 'node:crypto';
import { test } from 'vitest';
import { EvidenceEnvelopeBuilder } from '../../src/kernel/receipts/evidence/evidenceEnvelopeBuilder.ts';
import { EvidenceVerifier } from '../../src/kernel/receipts/evidence/evidenceVerifier.ts';
import { WitnessThreshold } from '../../src/kernel/receipts/witness/witnessThreshold.ts';

const pair = generateKeyPairSync('ed25519');
const sign = (bytes: Uint8Array): Uint8Array => signSync(null, bytes, pair.privateKey);
const verify = (bytes: Uint8Array, sig: Uint8Array): boolean => verifySync(null, bytes, pair.publicKey, sig);
const statement = { subject: 'tool-call:edit:1', predicate: { decision: 'allow', policyDigest: 'a'.repeat(64) } };
const anchor = { kind: 'rekor' as const, value: 'abcd', anchoredAt: '2026-12-15T00:00:00Z' };

test('EvidenceEnvelopeBuilder + EvidenceVerifier：合法信封离线验证通过', () => {
  const envelope = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 'application/vnd.in-toto+json', signerId: 'gateway-1', sign, anchors: [anchor],
  });
  assert.ok(envelope);
  assert.equal(envelope.version, 1);
  const verdict = EvidenceVerifier.verify(envelope, verify);
  assert.equal(verdict.valid, true);
  assert.deepEqual(verdict.reasons, []);
  assert.equal(verdict.hashMatches, true);
  assert.equal(verdict.signatureValid, true);
  assert.equal(verdict.anchorPresent, true);
});

test('EvidenceVerifier：篡改 payload / 签名 / 主体 / 缺锚均 fail-closed', () => {
  const envelope = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 'application/vnd.in-toto+json', signerId: 'gateway-1', sign, anchors: [anchor],
  });
  assert.ok(envelope);
  // 篡改 payload（哈希不再匹配）。
  assert.equal(EvidenceVerifier.verify({ ...envelope, payload: '{}' }, verify).valid, false);
  // 篡改签名。
  assert.equal(EvidenceVerifier.verify({ ...envelope, signature: '00'.repeat(64) }, verify).valid, false);
  // 不受信主体。
  assert.equal(
    EvidenceVerifier.verify(envelope, verify, { requireAnchor: false, trustedSigners: ['other'] }).valid,
    false,
  );
  // 缺锚：严格策略拒绝，宽松策略放行。
  const noAnchor = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 'application/vnd.in-toto+json', signerId: 'gateway-1', sign,
  });
  assert.ok(noAnchor);
  assert.equal(EvidenceVerifier.verify(noAnchor, verify).reasons.includes('MISSING_ANCHOR'), true);
  assert.equal(EvidenceVerifier.verify(noAnchor, verify, { requireAnchor: false, trustedSigners: [] }).valid, true);
  // 空信封 / 缺信封。
  assert.equal(EvidenceVerifier.verify(null, verify).valid, false);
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
});

test('EvidenceVerifier：坏版本 / 非法 hex 签名 fail-closed', () => {
  const envelope = EvidenceEnvelopeBuilder.seal({
    statement, payloadType: 't', signerId: 's', sign, anchors: [anchor],
  });
  assert.ok(envelope);
  const badVersion = EvidenceVerifier.verify({ ...envelope, version: 2 as 1 }, verify);
  assert.equal(badVersion.valid, false);
  assert.equal(badVersion.reasons.includes('BAD_VERSION'), true);
  // 奇数长度 hex → signatureBytes 返回 null → BAD_SIGNATURE（fail-closed）。
  const oddHex = EvidenceVerifier.verify({ ...envelope, signature: 'abc' }, verify);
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
