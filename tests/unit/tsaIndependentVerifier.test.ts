import assert from 'node:assert/strict';
import { sign as cryptoSign } from 'node:crypto';
import { test } from 'vitest';
import { TsaVerifier } from '../../scripts/tsaVerifier.ts';
import { TestX509 } from './rfc3161CertificateFixture.ts';
import { TstFixture } from './rfc3161Fixture.ts';

const payload = Buffer.from('payload-bytes', 'utf8');
const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 7 });
const token = TstFixture.token({
  eContent: TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', payload) }),
  signature: cryptoSign('sha256', TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', payload) }), leaf.keys.privateKey),
}).toString('base64');
const trust = { kind: 'certificate', certificatePem: leaf.pem };

test('独立 TSA 复核器：正确载荷 + 正确信任根 ⇒ verified', () => {
  const verdict = TsaVerifier.verify(token, payload, { trust });
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems));
  assert.equal(verdict.containsDigest, true);
});

test('独立 TSA 复核器：载荷被改 ⇒ IMPRINT_MISMATCH', () => {
  const verdict = TsaVerifier.verify(token, Buffer.from('tampered', 'utf8'), { trust });
  assert.equal(verdict.status, 'malformed');
  assert.equal(verdict.problems[0]?.code, 'ANCHOR_IMPRINT_MISMATCH');
});

test('独立 TSA 复核器：错误信任根 ⇒ SIGNATURE_INVALID', () => {
  const other = TestX509.selfSigned({ commonName: 'Other', serial: 8 });
  const verdict = TsaVerifier.verify(token, payload, { trust: { kind: 'certificate', certificatePem: other.pem } });
  assert.equal(verdict.status, 'malformed');
  assert.equal(verdict.problems[0]?.code, 'ANCHOR_SIGNATURE_INVALID');
});

test('独立 TSA 复核器：垃圾令牌 ⇒ MALFORMED', () => {
  const verdict = TsaVerifier.verify(Buffer.from('not-der').toString('base64'), payload, { trust });
  assert.equal(verdict.status, 'malformed');
  assert.equal(verdict.problems[0]?.code, 'ANCHOR_MALFORMED');
});
