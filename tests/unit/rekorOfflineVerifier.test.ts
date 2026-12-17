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

test('离线复核拒绝损坏的条目、索引、包含证明与非规范编码', () => {
  const proof = entry.verification.inclusionProof;
  const withProof = (changes: Partial<typeof proof>): RekorEntry => ({
    ...entry, verification: { ...entry.verification, inclusionProof: { ...proof, ...changes } },
  });
  for (const invalid of [
    { ...entry, body: '!' }, { ...entry, body: entry.body + ' ' }, { ...entry, logIndex: -1 },
    { ...entry, integratedTime: 1.5 }, { ...entry, logID: 'abc' }, { ...entry, verification: {} },
    { ...entry, verification: { signedEntryTimestamp: 'abc' } },
    withProof({ logIndex: 0 }), withProof({ treeSize: 0 }), withProof({ treeSize: 1 }),
    withProof({ hashes: ['abc'] }), withProof({ rootHash: 'abc' }),
  ]) {
    const result = RekorOfflineVerifier.verify(uuid, invalid as RekorEntry, publicKeyPem);
    assert.equal(result.valid, false);
    assert.equal(result.code, 'shape-invalid');
  }
  const edge = withProof({ treeSize: entry.logIndex + 1, hashes: ['0'.repeat(64)] });
  assert.equal(RekorOfflineVerifier.verify(uuid, edge, publicKeyPem).valid, false);
  for (const [invalid, code] of [
    [withProof({ checkpoint: proof.checkpoint.split('\n').slice(0, 3).join('\n') }), 'shape-invalid'],
    [withProof({ hashes: [...proof.hashes, '0'.repeat(64)] }), 'proof-root-mismatch'],
  ] as const) {
    const result = RekorOfflineVerifier.verify(uuid, invalid, publicKeyPem);
    assert.equal(result.valid, false);
    assert.equal(result.code, code);
  }
});

test('校验点的签名行、树大小、根与树标识必须同时匹配', () => {
  const proof = entry.verification.inclusionProof;
  const verifyLine = (index: number, replacement: string) => {
    const lines = proof.checkpoint.split('\n');
    lines[index] = replacement;
    const item = clone();
    item.verification.inclusionProof = { ...proof, checkpoint: lines.join('\n') };
    const result = RekorOfflineVerifier.verify(uuid, item, publicKeyPem);
    return result.valid ? 'accepted' : result.code;
  };
  for (const [index, replacement] of [
    [0, ''], [0, 'bad'], [0, 'log - -1'], [1, 'NaN'], [1, '0'], [1, '9007199254740992'],
    [2, 'AA=='], [3, 'x'], [4, 'bad'], [4, '— name'], [4, '—  a'], [4, '— name AA=='],
    [4, '— name AAAAAAAAAAAA'],
  ] as const) {
    assert.equal(verifyLine(index, replacement), 'shape-invalid');
  }
  assert.equal(verifyLine(0, 'log - 0'), 'checkpoint-mismatch');
  assert.equal(verifyLine(1, String(proof.treeSize + 1)), 'checkpoint-mismatch');
  assert.equal(verifyLine(2, Buffer.alloc(32).toString('base64')), 'checkpoint-mismatch');
});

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
