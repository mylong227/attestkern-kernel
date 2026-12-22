/**
 * RFC 3161 验证器单元测试（真实解析 + 真实验签，而非 base64 子串包含）。
 *
 * 关键回归：`token = base64(digest)`（字节里确实包含载荷摘要）必须判 `malformed`；
 * RSA/ECDSA 签名路径用 `node:crypto` 现场生成密钥并真实签名，篡改一个字节必须判
 * `signature-invalid`——这证明复核依赖密码学验证而不是「包含」。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { test } from 'vitest';

import { Rfc3161Verifier } from '../../src/kernel/receipts/anchors/rfc3161Verifier.ts';
import { TestDer, TstFixture } from './rfc3161Fixture.ts';

const rsaKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsaPublicKeyPem = rsaKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const ecKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ecPublicKeyPem = ecKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

test('rfc3161-status-only：只有 PKIStatusInfo 的响报道出 statusName，且不判验证', () => {
  const response = TstFixture.timeStampResponse({ status: 0 });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), Buffer.from('payload'));
  assert.equal(verdict.status, 'malformed');
  assert.equal(verdict.statusName, 'granted');
  assert.equal(verdict.imprintMatched, false);
  assert.equal(verdict.signatureChecked, false);
  assert.equal(verdict.signatureVerified, false);
  assert.equal(verdict.problems[0]?.code, 'ANCHOR_MALFORMED');
  assert.match(verdict.problems[0]?.detail ?? '', /timeStampToken/);
});

test('rfc3161-rejection：status=rejection 如实报告且绝不 verified', () => {
  const response = TstFixture.timeStampResponse({ status: 2 });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), Buffer.from('payload'));
  assert.equal(verdict.status, 'malformed');
  assert.equal(verdict.statusName, 'rejection');
  assert.equal(verdict.signatureChecked, false);
  assert.equal(verdict.signatureVerified, false);
  assert.equal(verdict.problems[0]?.code, 'ANCHOR_MALFORMED');
});

test('rfc3161-unsupported-hash：imprint 算法不认识 ⇒ unsupported + ANCHOR_UNSUPPORTED_HASH', () => {
  const eContent = TstFixture.tstInfo({
    hashedMessage: Buffer.alloc(20, 7),
    hashOid: TstFixture.SHA1_OID,
  });
  const response = TstFixture.token({
    eContent,
    signature: Buffer.alloc(64, 1),
  });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), Buffer.from('payload'));
  assert.equal(verdict.status, 'unsupported');
  assert.equal(verdict.statusName, 'granted');
  assert.equal(verdict.imprintMatched, false);
  assert.equal(verdict.signatureChecked, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_UNSUPPORTED_HASH'));
});

test('rfc3161-malformed：base64 字节里包含载荷摘要但不是 TimeStampResp ⇒ malformed（反 containment）', () => {
  const payload = Buffer.from('payload-that-old-implementation-used');
  const digest = TstFixture.digest('sha256', payload);
  const forgedToken = digest.toString('base64');
  // 旧实现（token 字节 includes digest）会把这个令牌当成「形态匹配」。
  assert.ok(Buffer.from(forgedToken, 'base64').includes(digest));
  const verdict = Rfc3161Verifier.verify(forgedToken, payload);
  assert.equal(verdict.status, 'malformed');
  assert.equal(verdict.imprintMatched, false);
  assert.equal(verdict.signatureChecked, false);
  assert.equal(verdict.signatureVerified, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_MALFORMED'));
});

test('rfc3161-imprint-mismatch：载荷摘要不符 ⇒ imprint-mismatch + ANCHOR_IMPRINT_MISMATCH', () => {
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', Buffer.from('what-the-tsa-saw')),
  });
  const response = TstFixture.token({ eContent, signature: Buffer.alloc(256, 1) });
  const verdict = Rfc3161Verifier.verify(
    response.toString('base64'),
    Buffer.from('different-payload'),
  );
  assert.equal(verdict.status, 'imprint-mismatch');
  assert.equal(verdict.imprintMatched, false);
  assert.equal(verdict.signatureChecked, false);
  assert.equal(verdict.signatureVerified, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_IMPRINT_MISMATCH'));
});

test('rfc3161-untrusted：imprint 匹配但无信任输入 ⇒ untrusted（绝不 verified）', () => {
  const payload = Buffer.from('receipt-payload-bytes');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const response = TstFixture.token({ eContent, signature: Buffer.alloc(256, 1) });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload);
  assert.equal(verdict.status, 'untrusted');
  assert.equal(verdict.imprintMatched, true);
  assert.equal(verdict.signatureChecked, false);
  assert.equal(verdict.signatureVerified, false);
  assert.equal(verdict.genTime, TstFixture.GEN_TIME);
  assert.equal(verdict.hashAlgorithmOid, TstFixture.SHA256_OID);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_UNTRUSTED'));
});

test('rfc3161-nonce：expectedNonce 匹配 ⇒ verified；缺失/不等 ⇒ ANCHOR_NONCE_MISMATCH', () => {
  const payload = Buffer.from('nonce-payload');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
    nonce: 42,
  });
  const signature = cryptoSign('sha256', eContent, rsaKeys.privateKey);
  const token = TstFixture.token({ eContent, signature }).toString('base64');
  const trust = { kind: 'spki' as const, publicKeyPem: rsaPublicKeyPem };

  const verified = Rfc3161Verifier.verify(token, payload, { trust, expectedNonce: '42' });
  assert.equal(verified.status, 'verified');
  assert.equal(verified.nonceChecked, true);
  assert.equal(verified.nonceMatched, true);
  assert.equal(verified.nonce, '2a');

  const mismatch = Rfc3161Verifier.verify(token, payload, { trust, expectedNonce: '43' });
  assert.equal(mismatch.status, 'untrusted');
  assert.equal(mismatch.nonceMatched, false);
  assert.ok(mismatch.problems.some((problem) => problem.code === 'ANCHOR_NONCE_MISMATCH'));

  const noNonce = Rfc3161Verifier.verify(
    TstFixture.token({
      eContent: TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', payload) }),
      signature,
    }).toString('base64'),
    payload,
    { trust, expectedNonce: '42' },
  );
  assert.equal(noNonce.status, 'untrusted');
  assert.ok(noNonce.problems.some((problem) => problem.code === 'ANCHOR_NONCE_MISMATCH'));
});

test('rfc3161-nonce-ambiguous-hex：全数字十六进制 nonce 不被误判（2026-12-12 CR4）', () => {
  const payload = Buffer.from('ambiguous-nonce-payload');
  // 0x12345678901234 的十六进制写法恰好**全是十进制数字字符**：旧读端按十进制优先解释，
  // 会算成 'b3b3a4e5d9a' 而与令牌不符——一份真实可验签的锚定被判 ANCHOR_NONCE_MISMATCH。
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
    nonce: 0x12345678901234,
  });
  const signature = cryptoSign('sha256', eContent, rsaKeys.privateKey);
  const token = TstFixture.token({ eContent, signature }).toString('base64');
  const trust = { kind: 'spki' as const, publicKeyPem: rsaPublicKeyPem };
  const verdict = Rfc3161Verifier.verify(token, payload, {
    trust,
    expectedNonce: '12345678901234',
  });
  assert.equal(verdict.status, 'verified');
  assert.equal(verdict.nonce, '12345678901234');
  assert.equal(verdict.nonceMatched, true);
});

test('rfc3161-time：未来 genTime 超偏移 / 超过 maxAge ⇒ ANCHOR_TIME_INVALID', () => {
  const payload = Buffer.from('time-payload');
  const trust = { kind: 'spki' as const, publicKeyPem: rsaPublicKeyPem };
  const future = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
    genTime: '20990101000000Z',
  });
  const futureVerdict = Rfc3161Verifier.verify(
    TstFixture.token({ eContent: future, signature: cryptoSign('sha256', future, rsaKeys.privateKey) }).toString('base64'),
    payload,
    { trust },
  );
  assert.equal(futureVerdict.status, 'untrusted');
  assert.ok(futureVerdict.problems.some((problem) => problem.code === 'ANCHOR_TIME_INVALID'));

  const old = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
    genTime: '20200101000000Z',
  });
  const oldVerdict = Rfc3161Verifier.verify(
    TstFixture.token({ eContent: old, signature: cryptoSign('sha256', old, rsaKeys.privateKey) }).toString('base64'),
    payload,
    { trust, maxAgeMs: 1_000 },
  );
  assert.equal(oldVerdict.status, 'untrusted');
  assert.ok(oldVerdict.problems.some((problem) => problem.code === 'ANCHOR_TIME_INVALID'));

  const precise = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
    genTime: '20261108120000.123Z',
  });
  const preciseVerdict = Rfc3161Verifier.verify(
    TstFixture.token({ eContent: precise, signature: cryptoSign('sha256', precise, rsaKeys.privateKey) }).toString('base64'),
    payload,
    { trust, now: new Date('2026-11-08T12:00:00.500Z') },
  );
  assert.equal(preciseVerdict.status, 'verified');
  assert.equal(preciseVerdict.genTimePrecisionMs, 1);
  assert.equal(preciseVerdict.genTimeAgeMs, 377);

  const verifier = new Rfc3161Verifier(() => new Date(Number.NaN));
  const token = TstFixture.token({ eContent: precise, signature: cryptoSign('sha256', precise, rsaKeys.privateKey) }).toString('base64');
  assert.equal(verifier.verify(token, payload, { trust }).problems[0]?.code, 'ANCHOR_TIME_INVALID');
  const explicit = verifier.verify(token, payload, { trust, now: new Date('2026-11-08T12:00:00.500Z') });
  assert.deepEqual(explicit, preciseVerdict);
});

test('rfc3161-verified-rsa：真实 RSA-SHA256/384/512 签名 + imprint 匹配 ⇒ verified', () => {
  const cases = [
    { hash: 'sha256' as const, hashOid: TstFixture.SHA256_OID, signatureOid: TstFixture.RSA_SHA256_OID },
    { hash: 'sha384' as const, hashOid: TstFixture.SHA384_OID, signatureOid: TstFixture.RSA_SHA384_OID },
    { hash: 'sha512' as const, hashOid: TstFixture.SHA512_OID, signatureOid: TstFixture.RSA_SHA512_OID },
  ];
  for (const item of cases) {
    const payload = Buffer.from(`payload-${item.hash}`);
    const eContent = TstFixture.tstInfo({
      hashedMessage: TstFixture.digest(item.hash, payload),
      hashOid: item.hashOid,
    });
    const signature = cryptoSign(item.hash, eContent, rsaKeys.privateKey);
    const response = TstFixture.token({
      eContent,
      signature,
      digestOid: item.hashOid,
      signatureOid: item.signatureOid,
    });
    const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload, {
      trust: { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
    });
    assert.equal(verdict.status, 'verified', `${item.hash}: ${JSON.stringify(verdict.problems)}`);
    assert.equal(verdict.imprintMatched, true);
    assert.equal(verdict.signatureChecked, true);
    assert.equal(verdict.signatureVerified, true);
    assert.equal(verdict.genTime, TstFixture.GEN_TIME);
    assert.match(verdict.signerFingerprint ?? '', /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    assert.equal(verdict.problems.length, 0);
  }
});

test('rfc3161-verified-ecdsa：真实 ECDSA-SHA256 签名同样可验', () => {
  const payload = Buffer.from('ecdsa-payload');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const signature = cryptoSign('sha256', eContent, ecKeys.privateKey);
  const response = TstFixture.token({
    eContent,
    signature,
    signatureOid: TstFixture.ECDSA_SHA256_OID,
  });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload, {
    trust: { kind: 'spki', publicKeyPem: ecPublicKeyPem },
  });
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems));
  assert.equal(verdict.signatureVerified, true);
});

test('rfc3161-signature-invalid：签名字节被改 ⇒ signature-invalid（已查但不通过）', () => {
  const payload = Buffer.from('tamper-me');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const signature = cryptoSign('sha256', eContent, rsaKeys.privateKey);
  const mutated = Buffer.from(signature);
  mutated[10] = mutated[10]! ^ 0xff;
  const response = TstFixture.token({ eContent, signature: mutated });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload, {
    trust: { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
  });
  assert.equal(verdict.status, 'signature-invalid');
  assert.equal(verdict.imprintMatched, true);
  assert.equal(verdict.signatureChecked, true);
  assert.equal(verdict.signatureVerified, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_SIGNATURE_INVALID'));
});

test('rfc3161-signed-attrs：签名覆盖 DER SET OF signedAttrs，且校验 messageDigest', () => {
  const payload = Buffer.from('signed-attrs-payload');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const attributes = [
    TstFixture.messageDigestAttribute(TstFixture.digest('sha256', eContent)),
    TstFixture.contentTypeAttribute(),
  ];
  const signingInput = TstFixture.signedAttrsSet(attributes);
  const signature = cryptoSign('sha256', signingInput, rsaKeys.privateKey);
  const response = TstFixture.token({ eContent, signature, signedAttrs: attributes });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload, {
    trust: { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
  });
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems));
  assert.equal(verdict.signatureVerified, true);
});

test('rfc3161-signed-attrs-messageDigest：messageDigest 与 eContent 不符 ⇒ signature-invalid', () => {
  const payload = Buffer.from('signed-attrs-mismatch');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  // 签名本身对「错误的 signedAttrs」是有效的，但 messageDigest 不指向当前 eContent。
  const attributes = [TstFixture.messageDigestAttribute(Buffer.alloc(32, 0xaa))];
  const signature = cryptoSign(
    'sha256',
    TstFixture.signedAttrsSet(attributes),
    rsaKeys.privateKey,
  );
  const response = TstFixture.token({ eContent, signature, signedAttrs: attributes });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload, {
    trust: { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
  });
  assert.equal(verdict.status, 'signature-invalid');
  assert.equal(verdict.signatureChecked, true);
  assert.equal(verdict.signatureVerified, false);
  assert.match(verdict.problems[0]?.detail ?? '', /messageDigest/);
});

test('rfc3161-unsupported-signature：未知 CMS 签名算法 OID ⇒ unsupported（不猜）', () => {
  const payload = Buffer.from('pss-is-not-supported');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const response = TstFixture.token({
    eContent,
    signature: Buffer.alloc(256, 1),
    signatureOid: '1.2.840.113549.1.1.10', // RSASSA-PSS（未实现）
  });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload, {
    trust: { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
  });
  assert.equal(verdict.status, 'unsupported');
  assert.equal(verdict.signatureChecked, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_UNSUPPORTED_HASH'));
});

test('rfc3161-trust-input：证书 PEM 不可解析 ⇒ untrusted（fail-closed，不抛裸异常）', () => {
  const payload = Buffer.from('bad-cert-trust');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const signature = cryptoSign('sha256', eContent, rsaKeys.privateKey);
  const response = TstFixture.token({ eContent, signature });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload, {
    trust: { kind: 'certificate', certificatePem: 'not-a-certificate' },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.equal(verdict.signatureChecked, false);
  assert.equal(verdict.signatureVerified, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_UNTRUSTED'));
});

test('rfc3161-malformed-inputs：空/非 base64/截断/超限一律结构化 malformed，不抛裸异常', () => {
  const inputs = ['', '!!!', 'AAAA', 'MIIB', 'A'.repeat(1_400_000)];
  for (const input of inputs) {
    assert.doesNotThrow(() => Rfc3161Verifier.verify(input, Buffer.from('payload')));
    const verdict = Rfc3161Verifier.verify(input, Buffer.from('payload'));
    assert.equal(verdict.status, 'malformed');
    assert.ok(verdict.problems.length > 0);
    assert.equal(verdict.signatureVerified, false);
  }
});

test('rfc3161-bounded：深嵌套 DER 触发深度上限，返回 malformed 而非栈溢出', () => {
  let nested = TestDer.octetString(Buffer.alloc(0));
  for (let index = 0; index < 80; index += 1) {
    nested = TestDer.sequence(nested);
  }
  const verdict = Rfc3161Verifier.verify(nested.toString('base64'), Buffer.from('payload'));
  assert.equal(verdict.status, 'malformed');
  assert.match(verdict.problems[0]?.detail ?? '', /嵌套/);
});

test('rfc3161-certificates-field：SignedData 带 certificates 字段不破坏解析（仍用外部信任）', () => {
  const payload = Buffer.from('with-certificates-field');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const signature = cryptoSign('sha256', eContent, rsaKeys.privateKey);
  const response = TstFixture.token({
    eContent,
    signature,
    certificates: [TestDer.sequence(TestDer.integer(1))], // 结构合法的占位证书
  });
  const verdict = Rfc3161Verifier.verify(response.toString('base64'), payload, {
    trust: { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
  });
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems));
});
