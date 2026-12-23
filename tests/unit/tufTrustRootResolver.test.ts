import assert from 'node:assert/strict';
import { test } from 'vitest';
import { TufTrustRootResolver } from '../../src/kernel/receipts/evidence/tufTrustRootResolver.ts';
import { TufPinnedBundleVerifier } from '../../src/kernel/receipts/evidence/tufPinnedBundleVerifier.ts';

const identity = 'ci@example.com';
const issuer = 'https://issuer.example';
const rootDigest = 'c'.repeat(64);

const root = (over: Record<string, unknown> = {}) => ({
  digest: rootDigest, version: 5,
  validFromMs: 1_000_000, expiresAtMs: 9_000_000,
  validSignatures: 3, threshold: 2, ...over,
});

const bundleOf = (integratedTime: number) => ({
  mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
  dsseEnvelope: {
    payloadType: 'application/vnd.in-toto+json',
    payload: Buffer.from('{"hello":"world"}').toString('base64'),
    signatures: [{ sig: 'c2ln' }],
  },
  verificationMaterial: {
    certificate: `subject=${identity}; issuer=${issuer}`,
    trustRootDigest: rootDigest,
    tlogEntries: [{ logIndex: 1, logId: 'd'.repeat(64), inclusionProof: {}, integratedTime }],
  },
});

const verifySig = (): boolean => true;
const verifyTlog = (): boolean => true;

test('TufTrustRootResolver：签名达阈值、版本不回滚、时刻在窗口内才放行', () => {
  const now = 2_000_000;
  assert.ok(TufTrustRootResolver.resolve(root(), now) !== null);
  assert.equal(TufTrustRootResolver.resolve(root({ validSignatures: 1 }), now), null, '签名不足阈值');
  assert.equal(TufTrustRootResolver.resolve(root({ threshold: 0 }), now), null, '阈值非法');
  assert.equal(TufTrustRootResolver.resolve(root({ version: 1 }), now, 5), null, '版本回滚');
  assert.equal(TufTrustRootResolver.resolve(root(), 500_000), null, '早于生效');
  assert.equal(TufTrustRootResolver.resolve(root(), 9_000_000), null, '已经过期（右开区间）');
  assert.equal(TufTrustRootResolver.resolve(null, now), null, '形状非法');
});

test('TufTrustRootResolver：digestOf 与 canRotate 提供滚动更新判据', () => {
  const bytes = Buffer.from('canonical-trusted-root');
  const digest = TufTrustRootResolver.digestOf(bytes);
  assert.match(digest, /^[a-f0-9]{64}$/u);
  assert.equal(digest, TufTrustRootResolver.digestOf(bytes), '同字节同摘要');
  assert.notEqual(digest, TufTrustRootResolver.digestOf(Buffer.from('other')));
  assert.equal(TufTrustRootResolver.canRotate(root(), root({ version: 6 })), true);
  assert.equal(TufTrustRootResolver.canRotate(root(), root({ version: 4 })), false);
  assert.equal(TufTrustRootResolver.canRotate(root(), root({ version: 6, validSignatures: 1 })), false);
});

test('TufPinnedBundleVerifier：TUF 根无效或证据超出根有效期即 fail-closed', () => {
  const now = 2_000_000;
  // integratedTime 为秒：2_000_000_000ms 落在 [1e6, 9e6) 之外，但根窗口以 ms 计；
  // 用窗口覆盖 tlog 秒值的根来测正常路径。
  const wideRoot = root({ validFromMs: 0, expiresAtMs: 9_000_000_000_000 });
  const passed = TufPinnedBundleVerifier.verify(wideRoot, bundleOf(2_000_000_000), identity, issuer, now, verifySig, verifyTlog);
  assert.equal(passed.valid, true, JSON.stringify(passed.reasons));

  const expired = TufPinnedBundleVerifier.verify(root(), bundleOf(2_000_000_000), identity, issuer, now, verifySig, verifyTlog);
  assert.equal(expired.valid, false);
  assert.ok(expired.reasons.includes('TRUST_ROOT_EXPIRED_FOR_EVIDENCE'));

  const badRoot = TufPinnedBundleVerifier.verify(root({ validSignatures: 0 }), bundleOf(2_000_000_000), identity, issuer, now, verifySig, verifyTlog);
  assert.equal(badRoot.valid, false);
  assert.ok(badRoot.reasons.includes('TUF_ROOT_INVALID'));

  const rollback = TufPinnedBundleVerifier.verify(wideRoot, bundleOf(2_000_000_000), identity, issuer, now, verifySig, verifyTlog, 6);
  assert.equal(rollback.valid, false, 'TUF 版本低于已知最低值必须拒绝');
});

test('TufPinnedBundleVerifier：未提供可选日志时仍须验签，有日志时逐条检查半开时间窗', () => {
  const atStart = bundleOf(1000);
  const material = atStart.verificationMaterial;
  const verify = (bundle: unknown) =>
    TufPinnedBundleVerifier.verify(root(), bundle, identity, issuer, 2_000_000, verifySig, verifyTlog);
  const withoutLog = {
    ...atStart, verificationMaterial: { certificate: material.certificate, trustRootDigest: rootDigest },
  };
  const verdict = verify(withoutLog);
  assert.equal(verdict.valid, true);
  assert.equal(verdict.tlogVerified, false);
  assert.deepEqual(TufPinnedBundleVerifier.verify(
    root(), withoutLog, identity, issuer, 2_000_000, () => false,
  ).reasons, ['BAD_SIGNATURE']);
  assert.equal(verify(atStart).valid, true);
  for (const seconds of [999, 9000]) {
    const tlogEntries = [...material.tlogEntries, ...bundleOf(seconds).verificationMaterial.tlogEntries];
    const mixed = verify({ ...atStart, verificationMaterial: { ...material, tlogEntries } });
    assert.equal(mixed.valid, false);
    assert.deepEqual(mixed.reasons, ['TRUST_ROOT_EXPIRED_FOR_EVIDENCE']);
  }
});
