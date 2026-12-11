/**
 * wave6 清扫 · 回执残余（RFC3161 吊销证据 / 验证器吊销分支 / 选择性披露包绑定）。
 *
 * 覆盖既有判据未走到的出口：
 *  - `Rfc3161Verifier`：吊销证据「无法证明状态」的 untrusted 分支、非法 expectedNonce、
 *    imprint 长度不等；
 *  - `Rfc3161Revocation`：OCSP 签名失败 / unknown 状态 / 尚未生效 / producedAt 未来 /
 *    非法 BIT STRING；
 *  - `DisclosurePacks`：证书绑定条数超出回执链（悬空承诺）、绑定空链但前缀非空。
 *
 * 用测试夹具手写最小 DER（真实 RSA 签名），零出网、零子进程。
 */
import assert from 'node:assert/strict';
import { sign as cryptoSign } from 'node:crypto';
import { test } from 'vitest';

import { Rfc3161Verifier } from '../../../../src/kernel/receipts/anchors/rfc3161Verifier.ts';
import { Rfc3161Revocation } from '../../../../src/kernel/receipts/anchors/rfc3161Revocation.ts';
import { Rfc3161Oids } from '../../../../src/kernel/receipts/anchors/rfc3161Oids.ts';
import { DisclosurePacks } from '../../../../src/kernel/receipts/disclosurePack/disclosurePacks.ts';
import { ExecutionCertificates } from '../../../../src/kernel/receipts/executionCertificate/executionCertificates.ts';
import { TestDer, TstFixture } from '../../../unit/rfc3161Fixture.ts';
import { TestX509 } from '../../../unit/rfc3161CertificateFixture.ts';
import type { TestCert } from '../../../unit/rfc3161CertificateFixture.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';
import type { ExecutionCertificate } from '../../../../src/contracts/ports/receipts/executionCertificate.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

const RSA_SHA256 = Rfc3161Oids.RSA_SHA256;
const GEN_TIME = new Date('2026-11-08T12:00:00.000Z');

/** 最小 CRL 构造器（空 issuer Name；签名用叶子私钥）。 */
class CrlFixture {
  private constructor() {}

  public static of(
    leaf: TestCert,
    revokedSerials: readonly number[],
    thisUpdate = '20260101000000Z',
    nextUpdate = '20270101000000Z',
  ): string {
    const entries = revokedSerials.map((serial) =>
      TestDer.sequence(TestDer.integer(serial), TestDer.generalizedTime('20260601000000Z')),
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
  }
}

/** 最小 OCSP BasicResponse 构造器（可注入状态/时间/签名字节）。 */
class OcspFixture {
  private constructor() {}

  public static of(input: {
    readonly leaf: TestCert;
    readonly serial: number;
    readonly status: 'good' | 'revoked' | 'unknown';
    readonly thisUpdate?: string;
    readonly nextUpdate?: string;
    readonly producedAt?: string;
    readonly signatureBytes?: Buffer;
    readonly signatureElement?: Buffer;
  }): string {
    const certId = TestDer.sequence(
      TestDer.algorithm(Rfc3161Oids.SHA256),
      TestDer.octetString(Buffer.alloc(32, 1)),
      TestDer.octetString(Buffer.alloc(32, 2)),
      TestDer.integer(input.serial),
    );
    const status =
      input.status === 'revoked'
        ? TestDer.context(1, TestDer.generalizedTime('20260601000000Z'))
        : input.status === 'unknown'
          ? TestDer.context(2, Buffer.alloc(0))
          : TestDer.context(0, Buffer.alloc(0));
    const single = TestDer.sequence(
      certId,
      status,
      TestDer.generalizedTime(input.thisUpdate ?? '20261108120000Z'),
      TestDer.context(0, TestDer.generalizedTime(input.nextUpdate ?? '20270101000000Z')),
    );
    const tbs = TestDer.sequence(
      TestDer.context(0, TestDer.integer(1)),
      TestDer.sequence(),
      TestDer.generalizedTime(input.producedAt ?? '20261108120000Z'),
      TestDer.sequence(single),
    );
    const signature = input.signatureBytes ?? cryptoSign('sha256', tbs, input.leaf.keys.privateKey);
    const basic = TestDer.sequence(
      tbs,
      TestDer.algorithm(RSA_SHA256),
      input.signatureElement ?? TestDer.tlv(0x03, Buffer.concat([Buffer.from([0]), signature])),
    );
    const responseBytes = TestDer.sequence(
      TestDer.oid(Rfc3161Oids.OCSP_BASIC),
      TestDer.octetString(basic),
    );
    return TestDer.sequence(
      TestDer.tlv(0x0a, Buffer.from([0])),
      TestDer.context(0, responseBytes),
    ).toString('base64');
  }
}

/** 一句话事件。 */
const eventOf = (sessionId: string, seq: number): SessionEvent => ({
  id: `${sessionId}-${String(seq)}`,
  type: 'user',
  sessionId,
  timestamp: '2026-11-08T12:00:00.000Z',
  seq,
  payload: `事件-${String(seq)}`,
});

/** 最小回执。 */
const receiptOf = (sessionId: string, seq = 1): ActionReceipt => ({
  payload: {
    receiptId: `r-${String(seq)}`,
    issuerId: 'issuer-1',
    sessionId,
    seq,
    timestamp: '2026-11-08T12:00:00.000Z',
    previousReceiptHash: '0'.repeat(64),
    action: { kind: 'checkpoint', label: 'cp', eventCount: seq },
  },
  signature: null,
  anchors: [],
});

test('Rfc3161Verifier：吊销证据「无法证明状态」⇒ untrusted + ANCHOR_UNTRUSTED（不冒充未吊销）', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const payload = Buffer.from('revocation-unproven');
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', payload) });
  const token = TstFixture.token({
    eContent,
    signature: cryptoSign('sha256', eContent, leaf.keys.privateKey),
  }).toString('base64');
  const expiredCrl = CrlFixture.of(leaf, [], '20250101000000Z', '20260101000000Z');
  const verdict = Rfc3161Verifier.verify(token, payload, {
    trust: { kind: 'certificate', certificatePem: leaf.pem },
    revocation: { crls: [expiredCrl] },
    revocationIssuerPem: leaf.pem,
    now: GEN_TIME,
  });
  assert.equal(verdict.status, 'untrusted');
  assert.equal(verdict.revocationChecked, true);
  assert.equal(verdict.revoked, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_UNTRUSTED'));
  assert.match(verdict.problems[0]?.detail ?? '', /吊销证据无法证明状态/u);
});

test('Rfc3161Verifier：expectedNonce 不可解析 / imprint 长度不符两条拒绝路径', () => {
  const payload = Buffer.from('bad-nonce');
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', payload) });
  const token = TstFixture.token({ eContent, signature: Buffer.alloc(256, 1) }).toString('base64');
  const badNonce = Rfc3161Verifier.verify(token, payload, { expectedNonce: 'not-a-number' });
  assert.equal(badNonce.status, 'untrusted');
  assert.ok(badNonce.problems.some((problem) => problem.code === 'ANCHOR_NONCE_MISMATCH'));
  assert.match(badNonce.problems[0]?.detail ?? '', /不是可解析的十进制/u);

  const shortDigest = TstFixture.tstInfo({ hashedMessage: Buffer.alloc(20, 7) });
  const mismatch = Rfc3161Verifier.verify(
    TstFixture.token({ eContent: shortDigest, signature: Buffer.alloc(256, 1) }).toString('base64'),
    payload,
  );
  assert.equal(mismatch.status, 'imprint-mismatch');
  assert.equal(mismatch.imprintMatched, false);
});

test('Rfc3161Revocation：OCSP 签名失败 / unknown / 尚未生效 / producedAt 未来 都 checked:false', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const context = { leafCertificatePem: leaf.pem, issuerCertificatePem: leaf.pem, genTime: GEN_TIME };

  const badSignature = Buffer.from(OcspFixture.of({ leaf, serial: 42, status: 'good' }), 'base64');
  badSignature[badSignature.length - 1] = (badSignature[badSignature.length - 1] ?? 0) ^ 0xff;
  const signatureVerdict = Rfc3161Revocation.check({
    ocspResponses: [badSignature.toString('base64')],
  }, context);
  assert.equal(signatureVerdict.checked, false);
  assert.match(signatureVerdict.detail ?? '', /签名/u);

  const unknown = Rfc3161Revocation.check({
    ocspResponses: [OcspFixture.of({ leaf, serial: 42, status: 'unknown' })],
  }, context);
  assert.equal(unknown.checked, false);
  assert.match(unknown.detail ?? '', /unknown/u);

  const notYetValid = Rfc3161Revocation.check({
    ocspResponses: [OcspFixture.of({
      leaf,
      serial: 42,
      status: 'good',
      thisUpdate: '20270101000000Z',
      nextUpdate: '20280101000000Z',
    })],
  }, context);
  assert.equal(notYetValid.checked, false);
  assert.match(notYetValid.detail ?? '', /尚未生效/u);

  const producedFuture = Rfc3161Revocation.check({
    ocspResponses: [OcspFixture.of({
      leaf,
      serial: 42,
      status: 'good',
      producedAt: '20261108130000Z',
    })],
  }, context);
  assert.equal(producedFuture.checked, false);
  assert.match(producedFuture.detail ?? '', /producedAt/u);
});

test('Rfc3161Revocation：非法 BIT STRING 与未提供 issuer 的 CRL 都按 fail-closed 处理', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const context = { leafCertificatePem: leaf.pem, issuerCertificatePem: leaf.pem, genTime: GEN_TIME };
  const invalidBitString = OcspFixture.of({
    leaf,
    serial: 42,
    status: 'good',
    signatureElement: TestDer.tlv(0x03, Buffer.alloc(0)),
  });
  const verdict = Rfc3161Revocation.check({ ocspResponses: [invalidBitString] }, context);
  assert.equal(verdict.checked, false);
  assert.match(verdict.detail ?? '', /BIT STRING|解析失败/u);

  const noIssuer = Rfc3161Revocation.check(
    { crls: [CrlFixture.of(leaf, [])] },
    { leafCertificatePem: leaf.pem, genTime: GEN_TIME },
  );
  assert.equal(noIssuer.checked, true, '缺 issuer 时用叶子证书自签验证');
  assert.equal(noIssuer.revoked, false);
});

test('DisclosurePacks：证书绑定 2 条但只给 1 条回执 ⇒ 悬空承诺拒绝', () => {
  const events = [eventOf('sess-1', 1), eventOf('sess-1', 2)];
  const certificate = {
    ...ExecutionCertificates.build({ events }),
    receipt: { issuerId: 'issuer-1', receiptCount: 2, tailHash: 'a'.repeat(64) },
  };
  assert.throws(
    () =>
      DisclosurePacks.build({
        runs: [{ events, indices: [0], certificate }],
        receipts: [receiptOf('sess-1', 1)],
      }),
    /悬空承诺/u,
  );
});

test('DisclosurePacks.verify：绑定空链但前缀非空 ⇒ RECEIPT_BINDING_MISMATCH', () => {
  const events = [eventOf('sess-1', 1)];
  const certificate: ExecutionCertificate = {
    ...ExecutionCertificates.build({ events }),
    receipt: { issuerId: 'issuer-1', receiptCount: 0, tailHash: '0'.repeat(64) },
  };
  const verdict = DisclosurePacks.verify({
    kind: 'disclosure-pack',
    version: 1,
    exportedAt: '2026-11-08T12:00:00.000Z',
    sessions: [{ sessionId: 'sess-1', certificate, disclosed: [] }],
    receipts: [receiptOf('sess-1', 1)],
  });
  assert.equal(verdict.ok, false);
  const binding = verdict.problems.find((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH');
  assert.ok(binding !== undefined, '必须报绑定不匹配');
  assert.match(binding.detail, /空链/u);
});
