/**
 * RFC 3161 离线吊销证据判据（2026-11-08 闭环）。
 *
 * 用真实 RSA 签名构造最小 CRL / OCSP BasicResponse，锁三件事：
 *  1. 命中叶子序列号 ⇒ checked:true / revoked:true；
 *  2. 未命中 ⇒ checked:true / revoked:false；
 *  3. 签名被改 / 过期 ⇒ checked:false（fail-closed，绝不冒充「未吊销」）。
 */
import assert from 'node:assert/strict';
import { sign as cryptoSign } from 'node:crypto';
import { test } from 'vitest';

import { Rfc3161Revocation } from '../../src/kernel/receipts/anchors/rfc3161Revocation.ts';
import { Rfc3161Oids } from '../../src/kernel/receipts/anchors/rfc3161Oids.ts';
import { Rfc3161Verifier } from '../../src/kernel/receipts/anchors/rfc3161Verifier.ts';
import { TestDer, TstFixture } from './rfc3161Fixture.ts';
import { TestX509 } from './rfc3161CertificateFixture.ts';

const RSA_SHA256 = Rfc3161Oids.RSA_SHA256;
const GEN_TIME = new Date('2026-11-08T12:00:00.000Z');

/** 构造一份最小 CRL（空 issuer Name；签名用叶子私钥）。 */
const crlOf = (
  leaf: ReturnType<typeof TestX509.selfSigned>,
  revokedSerials: readonly number[],
  thisUpdate = '20260101000000Z',
  nextUpdate = '20270101000000Z',
): string => {
  const entries = revokedSerials.map((serial) =>
    TestDer.sequence(
      TestDer.integer(serial),
      TestDer.generalizedTime('20260601000000Z'),
    ),
  );
  const tbs = TestDer.sequence(
    TestDer.sequence(TestDer.algorithm(RSA_SHA256)),
    TestDer.sequence(),
    TestDer.generalizedTime(thisUpdate),
    TestDer.generalizedTime(nextUpdate),
    ...(entries.length > 0 ? [TestDer.sequence(...entries)] : []),
  );
  const signature = cryptoSign('sha256', tbs, leaf.keys.privateKey);
  const list = TestDer.sequence(
    tbs,
    TestDer.algorithm(RSA_SHA256),
    TestDer.tlv(0x03, Buffer.concat([Buffer.from([0]), signature])),
  );
  return list.toString('base64');
};

/** 构造一份最小 OCSP BasicResponse（空 responderID；签名用叶子私钥）。 */
const ocspOf = (
  leaf: ReturnType<typeof TestX509.selfSigned>,
  serial: number,
  revoked: boolean,
  thisUpdate = '20261108120000Z',
  nextUpdate = '20270101000000Z',
): string => {
  const certId = TestDer.sequence(
    TestDer.algorithm(Rfc3161Oids.SHA256),
    TestDer.octetString(Buffer.alloc(32, 1)),
    TestDer.octetString(Buffer.alloc(32, 2)),
    TestDer.integer(serial),
  );
  const status = revoked
    ? TestDer.context(1, TestDer.generalizedTime('20260601000000Z'))
    : TestDer.context(0, Buffer.alloc(0));
  const single = TestDer.sequence(
    certId,
    status,
    TestDer.generalizedTime(thisUpdate),
    TestDer.context(0, TestDer.generalizedTime(nextUpdate)),
  );
  const tbs = TestDer.sequence(
    TestDer.context(0, TestDer.integer(1)),
    TestDer.sequence(),
    TestDer.generalizedTime('20261108120000Z'),
    TestDer.sequence(single),
  );
  const signature = cryptoSign('sha256', tbs, leaf.keys.privateKey);
  const basic = TestDer.sequence(
    tbs,
    TestDer.algorithm(RSA_SHA256),
    TestDer.tlv(0x03, Buffer.concat([Buffer.from([0]), signature])),
  );
  const responseBytes = TestDer.sequence(
    TestDer.oid(Rfc3161Oids.OCSP_BASIC),
    TestDer.octetString(basic),
  );
  return TestDer.sequence(
    TestDer.tlv(0x0a, Buffer.from([0])),
    TestDer.context(0, responseBytes),
  ).toString('base64');
};

test('rfc3161-revocation-crl：命中序列号 ⇒ revoked；未命中 ⇒ checked 且未吊销', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const context = { leafCertificatePem: leaf.pem, issuerCertificatePem: leaf.pem, genTime: GEN_TIME };
  const hit = Rfc3161Revocation.check({ crls: [crlOf(leaf, [42])] }, context);
  assert.equal(hit.checked, true);
  assert.equal(hit.revoked, true);
  const clean = Rfc3161Revocation.check({ crls: [crlOf(leaf, [43])] }, context);
  assert.equal(clean.checked, true);
  assert.equal(clean.revoked, false);
});

test('rfc3161-revocation-crl：过期 / 签名被改 ⇒ checked:false（不冒充未吊销）', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const context = { leafCertificatePem: leaf.pem, issuerCertificatePem: leaf.pem, genTime: GEN_TIME };
  const expired = Rfc3161Revocation.check(
    { crls: [crlOf(leaf, [42], '20250101000000Z', '20260101000000Z')] },
    context,
  );
  assert.equal(expired.checked, false);
  assert.match(expired.detail ?? '', /过期/u);

  const tampered = Buffer.from(crlOf(leaf, [42]), 'base64');
  tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
  const bad = Rfc3161Revocation.check(
    { crls: [tampered.toString('base64')] },
    context,
  );
  assert.equal(bad.checked, false);
  assert.match(bad.detail ?? '', /签名/u);
});

test('rfc3161-revocation-ocsp：命中 ⇒ revoked；未命中 ⇒ checked 且未吊销', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const context = { leafCertificatePem: leaf.pem, issuerCertificatePem: leaf.pem, genTime: GEN_TIME };
  const hit = Rfc3161Revocation.check({ ocspResponses: [ocspOf(leaf, 42, true)] }, context);
  assert.equal(hit.checked, true);
  assert.equal(hit.revoked, true);
  const clean = Rfc3161Revocation.check({ ocspResponses: [ocspOf(leaf, 42, false)] }, context);
  assert.equal(clean.checked, true);
  assert.equal(clean.revoked, false);
});

test('rfc3161-revocation-ocsp：过期 ⇒ checked:false', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const context = { leafCertificatePem: leaf.pem, issuerCertificatePem: leaf.pem, genTime: GEN_TIME };
  const expired = Rfc3161Revocation.check(
    { ocspResponses: [ocspOf(leaf, 42, false, '20250101000000Z', '20260101000000Z')] },
    context,
  );
  assert.equal(expired.checked, false);
  assert.match(expired.detail ?? '', /过期/u);
});

test('rfc3161-verifier-revocation：命中吊销 ⇒ untrusted + ANCHOR_REVOKED；干净 ⇒ verified', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const payload = Buffer.from('revocation-integration');
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payload),
  });
  const token = TstFixture.token({
    eContent,
    signature: cryptoSign('sha256', eContent, leaf.keys.privateKey),
  }).toString('base64');
  const baseOptions = {
    trust: { kind: 'certificate' as const, certificatePem: leaf.pem },
    now: new Date('2026-11-08T12:00:00.000Z'),
  };
  const revoked = Rfc3161Verifier.verify(token, payload, {
    ...baseOptions,
    revocation: { crls: [crlOf(leaf, [42])] },
    revocationIssuerPem: leaf.pem,
  });
  assert.equal(revoked.status, 'untrusted');
  assert.equal(revoked.revocationChecked, true);
  assert.equal(revoked.revoked, true);
  assert.ok(revoked.problems.some((problem) => problem.code === 'ANCHOR_REVOKED'));

  const clean = Rfc3161Verifier.verify(token, payload, {
    ...baseOptions,
    revocation: { crls: [crlOf(leaf, [43])] },
    revocationIssuerPem: leaf.pem,
  });
  assert.equal(clean.status, 'verified');
  assert.equal(clean.revocationChecked, true);
  assert.equal(clean.revoked, false);
});
