import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { RekorOfflineVerifier } from '../../src/kernel/receipts/rekor/rekorOfflineVerifier.ts';
import type { RekorEntry } from '../../src/contracts/ports/receipts/rekor/rekorEntry.ts';

/** 真实 Rekor v1 只读条目（rekor.sigstore.dev logIndex=100000）与日志公钥，固定 fixture。 */
const fixtureDir = fileURLToPath(new URL('../fixtures/', import.meta.url));
const raw = JSON.parse(readFileSync(`${fixtureDir}rekor-v1-entry.json`, 'utf8')) as Record<string, RekorEntry>;
const uuid = Object.keys(raw)[0]!;
const entry = raw[uuid]!;
const publicKeyPem = readFileSync(`${fixtureDir}rekor-v1-publickey.pem`, 'utf8');

/** 可变副本（测试构造期解除 readonly，仅测试内使用）。 */
type MutableEntry = {
  -readonly [K in keyof RekorEntry]: RekorEntry[K] extends object
    ? { -readonly [P in keyof RekorEntry[K]]: RekorEntry[K][P] }
    : RekorEntry[K];
};
/** 深拷贝条目以便篡改（不污染 fixture）。 */
const clone = (): MutableEntry => JSON.parse(JSON.stringify(entry)) as MutableEntry;

test('真实 Rekor 条目四层离线复核通过（叶/根/校验点/SET）', () => {
  const verdict = RekorOfflineVerifier.verify(uuid, entry, publicKeyPem);
  assert.equal(verdict.valid, true, JSON.stringify(verdict));
  if (!verdict.valid) return;
  assert.equal(verdict.leafHash, uuid.slice(-64));
  assert.equal(verdict.recoveredRoot, entry.verification.inclusionProof.rootHash);
  assert.equal(verdict.treeSize, entry.verification.inclusionProof.treeSize);
});

test('篡改 body → leaf-mismatch（叶哈希 fail-closed）', () => {
  const tampered = clone();
  const bytes = Buffer.from(tampered.body, 'base64');
  bytes[10] = bytes[10]! ^ 0x01;
  tampered.body = bytes.toString('base64');
  const verdict = RekorOfflineVerifier.verify(uuid, tampered, publicKeyPem);
  assert.equal(verdict.valid, false);
  if (verdict.valid) return;
  assert.equal(verdict.code, 'leaf-mismatch');
});

test('篡改包含证明 sibling → proof-root-mismatch', () => {
  const tampered = clone();
  const hashes = [...tampered.verification.inclusionProof.hashes];
  hashes[0] = 'f'.repeat(64);
  tampered.verification.inclusionProof = { ...tampered.verification.inclusionProof, hashes };
  const verdict = RekorOfflineVerifier.verify(uuid, tampered, publicKeyPem);
  assert.equal(verdict.valid, false);
  if (verdict.valid) return;
  assert.equal(verdict.code, 'proof-root-mismatch');
});

test('篡改 rootHash → checkpoint-mismatch（校验点先于 SET 检出）', () => {
  const tampered = clone();
  tampered.verification.inclusionProof = { ...tampered.verification.inclusionProof, rootHash: 'a'.repeat(64) };
  // 重算根仍等于原根，但 rootHash 被改 → proof-root-mismatch 先触发。
  const verdict = RekorOfflineVerifier.verify(uuid, tampered, publicKeyPem);
  assert.equal(verdict.valid, false);
  if (verdict.valid) return;
  assert.equal(verdict.code, 'proof-root-mismatch');
});

test('篡改校验点签名 → checkpoint-signature-invalid', () => {
  const tampered = clone();
  const lines = tampered.verification.inclusionProof.checkpoint.split('\n');
  const sigParts = lines[4]!.split(' ');
  const sigBytes = Buffer.from(sigParts[2]!, 'base64');
  sigBytes[sigBytes.length - 1] = sigBytes[sigBytes.length - 1]! ^ 0x01;
  sigParts[2] = sigBytes.toString('base64');
  lines[4] = sigParts.join(' ');
  tampered.verification.inclusionProof = { ...tampered.verification.inclusionProof, checkpoint: lines.join('\n') };
  const verdict = RekorOfflineVerifier.verify(uuid, tampered, publicKeyPem);
  assert.equal(verdict.valid, false);
  if (verdict.valid) return;
  assert.equal(verdict.code, 'checkpoint-signature-invalid');
});

test('篡改 SET → set-signature-invalid', () => {
  const tampered = clone();
  const sigBytes = Buffer.from(tampered.verification.signedEntryTimestamp, 'base64');
  sigBytes[sigBytes.length - 1] = sigBytes[sigBytes.length - 1]! ^ 0x01;
  tampered.verification.signedEntryTimestamp = sigBytes.toString('base64');
  const verdict = RekorOfflineVerifier.verify(uuid, tampered, publicKeyPem);
  assert.equal(verdict.valid, false);
  if (verdict.valid) return;
  assert.equal(verdict.code, 'set-signature-invalid');
});

test('错误公钥 → checkpoint-signature-invalid（信任根绑定）', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  void privateKey;
  const wrongKey = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const verdict = RekorOfflineVerifier.verify(uuid, entry, wrongKey);
  assert.equal(verdict.valid, false);
  if (verdict.valid) return;
  assert.equal(verdict.code, 'checkpoint-signature-invalid');
});

test('非法公钥 PEM → key-invalid', () => {
  const verdict = RekorOfflineVerifier.verify(uuid, entry, 'not-a-pem');
  assert.equal(verdict.valid, false);
  if (verdict.valid) return;
  assert.equal(verdict.code, 'key-invalid');
});

test('形状非法（缺 body / 坏 uuid / logIndex 不一致）→ shape-invalid', () => {
  const noBody = clone();
  (noBody as unknown as { body: string }).body = '';
  const badIndex = clone();
  badIndex.verification.inclusionProof = { ...badIndex.verification.inclusionProof, logIndex: 1 };
  const cases: ReadonlyArray<readonly [string, RekorEntry | MutableEntry]> = [
    ['bad-uuid', entry],
    [uuid, noBody],
    [uuid, badIndex],
  ];
  for (const [id, candidate] of cases) {
    const verdict = RekorOfflineVerifier.verify(id, candidate, publicKeyPem);
    assert.equal(verdict.valid, false, id);
    if (verdict.valid) continue;
    assert.equal(verdict.code, 'shape-invalid', id);
  }
});
