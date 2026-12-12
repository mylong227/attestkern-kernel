/**
 * RFC 3161 证书链校验判据（2026-11-08 收口）。
 *
 * 此前验证器只能证明「某把钥匙签了这份 TSTInfo」——没有链、有效期、EKU，任何自签钥匙都能
 * 拿到 `verified`。本套用例用**手写 DER 生成的真实证书**（`TestX509`，node:crypto 真签名）
 * 锁住七条：
 *  1. 固定信任根 + 签名链通过 ⇒ `verified`，`chainChecked/chainTrusted = true`；
 *  2. 中间 CA 链（root → intermediate → leaf）⇒ depth=3；
 *  3. EKU 缺失/非 critical ⇒ `untrusted`；
 *  4. keyUsage 缺失/未置 digitalSignature ⇒ `untrusted`；
 *  5. genTime 落在证书有效期之外 ⇒ `untrusted`（按时间戳时刻判，不是复核时刻）；
 *  6. 信任根不匹配 / 未给根 / policy 不在名单 ⇒ `untrusted`；
 *  7. 链通过但 CMS 签名被篡改 ⇒ `signature-invalid`，且 `chainTrusted` 仍为 true（事实分层）。
 */
import assert from 'node:assert/strict';
import { sign as cryptoSign } from 'node:crypto';
import { test } from 'vitest';

import { Rfc3161Verifier } from '../../src/kernel/receipts/anchors/rfc3161Verifier.ts';
import { TestX509, type TestCert } from './rfc3161CertificateFixture.ts';
import { TstFixture } from './rfc3161Fixture.ts';

/** 时间戳 EKU（id-kp-timeStamping）。 */
const EKU_TIME_STAMPING = '1.3.6.1.5.5.7.3.8';
/** 普通 TLS 服务端 EKU（不是 TSA 专用证书）。 */
const EKU_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

/** 一张合规的 TSA 叶子证书（由给定根签发）。 */
const tsaLeaf = (root: TestCert, overrides: { ekuOid?: string; ekuCritical?: boolean; keyUsage?: boolean; ca?: boolean } = {}): TestCert =>
  TestX509.issued(
    {
      commonName: 'AttestKernel Test TSA',
      extensions: [
        ...(overrides.ca === true ? [TestX509.extensionCa(true)] : []),
        TestX509.extensionEku([overrides.ekuOid ?? EKU_TIME_STAMPING], overrides.ekuCritical ?? true),
        ...(overrides.keyUsage === false
          ? []
          : [TestX509.extensionKeyUsage({ digitalSignature: true }, true)]),
      ],
    },
    root,
  );

/** 造一个由给定叶子私钥签名的完整令牌。 */
const tokenFor = (leaf: TestCert, payload: Buffer, genTime?: string): Buffer => {
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
    ...(genTime !== undefined ? { genTime } : {}),
  });
  const signature = cryptoSign('sha256', eContent, leaf.keys.privateKey);
  return TstFixture.token({ eContent, signature });
};

/** 根 CA（自签、CA=true）。 */
const rootCa = (): TestCert =>
  TestX509.selfSigned({ commonName: 'AttestKernel Test Root CA', extensions: [TestX509.extensionCa(true)] });

test('rfc3161-chain-verified：固定信任根 + 叶子合规 ⇒ verified，链事实为 true', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root);
  const payload = Buffer.from('chain-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: {
      kind: 'chain',
      certificatePem: leaf.pem,
      chainPem: [],
      trustedRoots: [root.pem],
    },
  });
  assert.equal(verdict.status, 'verified', verdict.problems.map((p) => p.detail).join(' / '));
  assert.equal(verdict.chainChecked, true);
  assert.equal(verdict.chainTrusted, true);
  assert.equal(verdict.signatureChecked, true);
  assert.equal(verdict.signatureVerified, true);
  assert.ok(verdict.signerFingerprint?.includes(':'));
});

test('rfc3161-chain-intermediate：root → intermediate → leaf 逐级验签通过（depth 3）', () => {
  const root = rootCa();
  const intermediate = TestX509.issued(
    {
      commonName: 'AttestKernel Test Intermediate CA',
      extensions: [
        TestX509.extensionCa(true),
        TestX509.extensionKeyUsage({ keyCertSign: true }, true),
      ],
    },
    root,
  );
  const leaf = tsaLeaf(intermediate);
  const payload = Buffer.from('intermediate-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: {
      kind: 'chain',
      certificatePem: leaf.pem,
      chainPem: [intermediate.pem],
      trustedRoots: [root.pem],
    },
  });
  assert.equal(verdict.status, 'verified', verdict.problems.map((p) => p.detail).join(' / '));
  assert.equal(verdict.chainTrusted, true);
});

test('rfc3161-chain-eku-missing：叶子没有 id-kp-timeStamping ⇒ untrusted（不降级为只验签名）', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root, { ekuOid: EKU_SERVER_AUTH });
  const payload = Buffer.from('eku-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.equal(verdict.chainChecked, true);
  assert.equal(verdict.chainTrusted, false);
  assert.equal(verdict.signatureChecked, false, '链未过时不得声称验过签名');
  assert.match(verdict.problems[0]?.detail ?? '', /id-kp-timeStamping/u);
});

test('rfc3161-chain-eku-not-critical：EKU 未标 critical ⇒ untrusted', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root, { ekuCritical: false });
  const payload = Buffer.from('eku-critical-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /critical/u);
});

test('rfc3161-chain-keyusage-missing：叶子缺 keyUsage ⇒ untrusted', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root, { keyUsage: false });
  const payload = Buffer.from('keyusage-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /keyUsage/u);
});

test('rfc3161-chain-validity：genTime 不在证书有效期 ⇒ untrusted（按时间戳时刻判）', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root);
  const payload = Buffer.from('validity-payload');
  // 证书有效期 2025–2035；genTime 取 2040 ⇒ 必须判无效。
  // 复核时刻取 2041（晚于 genTime），让「未来令牌」检查不抢先；本判据只测有效期。
  const verdict = Rfc3161Verifier.verify(
    tokenFor(leaf, payload, '20400101000000Z').toString('base64'),
    payload,
    {
      trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
      now: new Date('2041-01-01T00:00:00Z'),
    },
  );
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /无效|validTo/u);
});

test('rfc3161-chain-untrusted-root：链未终止于固定信任根 ⇒ untrusted', () => {
  const root = rootCa();
  const otherRoot = rootCa();
  const leaf = tsaLeaf(root);
  const payload = Buffer.from('wrong-root-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [otherRoot.pem] },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.equal(verdict.chainTrusted, false);
  assert.match(verdict.problems[0]?.detail ?? '', /断开|信任根/u);
});

test('rfc3161-chain-no-roots：trustedRoots 为空 ⇒ untrusted（不接受令牌自带根）', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root);
  const payload = Buffer.from('no-roots-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [root.pem], trustedRoots: [] },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /trustedRoots/u);
});

test('rfc3161-chain-policy：TSTInfo.policy 不在调用方名单 ⇒ untrusted', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root);
  const payload = Buffer.from('policy-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: {
      kind: 'chain',
      certificatePem: leaf.pem,
      chainPem: [],
      trustedRoots: [root.pem],
      policies: ['1.2.3.999'],
    },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /policy/u);
});

test('rfc3161-chain-leaf-is-ca：叶子是 CA 证书 ⇒ untrusted', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root, { ca: true });
  const payload = Buffer.from('leaf-ca-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /CA/u);
});

test('rfc3161-chain-intermediate-not-ca：非 CA 证书充当签发者 ⇒ untrusted（2026-12-12 CR4）', () => {
  const root = rootCa();
  // 攻击者持有的普通 TLS 叶子证书（由真实中间 CA 签发、有 EKU 但 cA=false）。
  const tlsLeaf = TestX509.issued(
    {
      commonName: 'attacker.example',
      extensions: [
        TestX509.extensionEku([EKU_SERVER_AUTH], false),
        TestX509.extensionKeyUsage({ digitalSignature: true }, true),
      ],
    },
    root,
  );
  // 用自己的私钥签一张「满足全部叶子判据」的假 TSA 叶子。
  const fakeTsa = tsaLeaf(tlsLeaf);
  const payload = Buffer.from('non-ca-issuer-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(fakeTsa, payload).toString('base64'), payload, {
    trust: {
      kind: 'chain',
      certificatePem: fakeTsa.pem,
      chainPem: [tlsLeaf.pem],
      trustedRoots: [root.pem],
    },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.equal(verdict.chainTrusted, false);
  assert.match(verdict.problems[0]?.detail ?? '', /不是 CA/u);
});

test('rfc3161-chain-pathlen：下级 CA 层数超过 pathLenConstraint ⇒ untrusted', () => {
  const root = rootCa();
  const caOne = TestX509.issued(
    { commonName: 'AttestKernel PathLen CA', extensions: [TestX509.extensionCa(true, 0)] },
    root,
  );
  const caTwo = TestX509.issued(
    { commonName: 'AttestKernel Nested CA', extensions: [TestX509.extensionCa(true)] },
    caOne,
  );
  const leaf = tsaLeaf(caTwo);
  const payload = Buffer.from('pathlen-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: {
      kind: 'chain',
      certificatePem: leaf.pem,
      chainPem: [caTwo.pem, caOne.pem],
      trustedRoots: [root.pem],
    },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /pathLenConstraint/u);
});

test('rfc3161-chain-issuer-keycertsign：CA 证书 keyUsage 缺 keyCertSign ⇒ untrusted', () => {
  const root = rootCa();
  const intermediate = TestX509.issued(
    {
      commonName: 'AttestKernel No KeyCertSign CA',
      extensions: [
        TestX509.extensionCa(true),
        TestX509.extensionKeyUsage({ digitalSignature: true }, true),
      ],
    },
    root,
  );
  const leaf = tsaLeaf(intermediate);
  const payload = Buffer.from('keycertsign-payload');
  const verdict = Rfc3161Verifier.verify(tokenFor(leaf, payload).toString('base64'), payload, {
    trust: {
      kind: 'chain',
      certificatePem: leaf.pem,
      chainPem: [intermediate.pem],
      trustedRoots: [root.pem],
    },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /keyCertSign/u);
});

test('rfc3161-chain-signature-invalid：链通过但签名被篡改 ⇒ signature-invalid，链事实仍为 true', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root);
  const payload = Buffer.from('tamper-payload');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const signature = cryptoSign('sha256', eContent, leaf.keys.privateKey);
  const tampered = Buffer.from(signature);
  const last = tampered.length - 1;
  tampered[last] = (tampered[last] ?? 0) ^ 0xff;
  const token = TstFixture.token({ eContent, signature: tampered });
  const verdict = Rfc3161Verifier.verify(token.toString('base64'), payload, {
    trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
  });
  assert.equal(verdict.status, 'signature-invalid');
  assert.equal(verdict.chainChecked, true);
  assert.equal(verdict.chainTrusted, true, '链本身可信是独立事实，不因签名失败而回退');
  assert.equal(verdict.signatureChecked, true);
  assert.equal(verdict.signatureVerified, false);
});
