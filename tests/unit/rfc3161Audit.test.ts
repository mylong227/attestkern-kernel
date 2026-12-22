/**
 * RFC 3161 锚定与审计包复核的集成测试。
 *
 * 锁：真实令牌（imprint + CMS 签名都过）⇒ `anchored:true`/`compliant:true`；
 * 伪造/截断令牌 ⇒ `anchored:false` + 具体 `ANCHOR_*` 码（不再靠 base64 子串包含）；
 * 没给 TSA 信任输入 ⇒ `untrusted`（绝不谎报锚定）。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { test } from 'vitest';

import { AuditPackVerifier, Rfc3161Verifier, AuditPacks, Jcs, JoseReceiptSigner, ReceiptChain } from '../../src/receipts.ts';
import type { ActionReceipt, AuditPack } from '../../src/receipts.ts';
import { TstFixture } from './rfc3161Fixture.ts';

const rsaKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsaPublicKeyPem = rsaKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const otherRsaKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherRsaPublicKeyPem = otherRsaKeys.publicKey
  .export({ type: 'spki', format: 'pem' })
  .toString();

/** 审计包夹具：签名回执链 + 真实 RFC 3161 令牌。 */
class AnchorAuditFixture {
  private constructor() {}

  /** 构造 n 条已签名回执（单 issuer 线性链）。 */
  public static async chainOf(
    count: number,
  ): Promise<{ signer: JoseReceiptSigner; receipts: readonly ActionReceipt[] }> {
    const signer = await JoseReceiptSigner.create({ kid: 'anchor-kid' });
    const chain = new ReceiptChain({
      issuerId: 'issuer-anchor',
      signer,
      now: () => '2026-11-08T00:00:00.000Z',
    });
    for (let index = 0; index < count; index += 1) {
      await chain.append({
        sessionId: 's',
        action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
      });
    }
    return { signer, receipts: chain.export() };
  }

  /** 回执 payload 的 JCS 字节（锚定/摘要的原始载荷）。 */
  public static payloadOf(receipt: ActionReceipt): Buffer {
    return Buffer.from(Jcs.serialize(receipt.payload), 'utf8');
  }

  /** 为给定载荷构造真实令牌（TSTInfo imprint + RSA-SHA256 CMS 签名）。 */
  public static tokenFor(payload: Buffer): string {
    const eContent = TstFixture.tstInfo({
      hashedMessage: TstFixture.digest('sha256', payload),
    });
    const signature = cryptoSign('sha256', eContent, rsaKeys.privateKey);
    return TstFixture.token({ eContent, signature }).toString('base64');
  }

  /** 挂上锚（不改 payload）。 */
  public static anchored(receipt: ActionReceipt, token: string): ActionReceipt {
    return {
      ...receipt,
      anchors: [{ kind: 'rfc3161', anchoredAt: '2026-11-08T00:00:00.000Z', token }],
    };
  }

  /** 单 issuer 审计包。 */
  public static packOf(receipts: readonly ActionReceipt[]): AuditPack {
    return { issuerId: 'issuer-anchor', exportedAt: '2026-11-08T00:00:00.000Z', receipts };
  }
}

test('rfc3161-audit-verified：真实令牌 ⇒ anchored:true、ANCHOR_VERIFIED，且无 ANCHOR_UNVERIFIED', async () => {
  const { signer, receipts } = await AnchorAuditFixture.chainOf(2);
  const anchored = receipts.map((receipt) =>
    AnchorAuditFixture.anchored(
      receipt,
      AnchorAuditFixture.tokenFor(AnchorAuditFixture.payloadOf(receipt)),
    ),
  );
  const verdict = AuditPacks.verify(
    AnchorAuditFixture.packOf(anchored),
    { 'anchor-kid': signer.publicSpki() },
    undefined,
    { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
  );
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.compliant, true, JSON.stringify(verdict.problems));
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_VERIFIED'));
  assert.ok(!verdict.problems.some((problem) => problem.code === 'ANCHOR_UNVERIFIED'));
  for (const one of verdict.verdicts) {
    assert.equal(one.anchorVerified, true);
    assert.equal(one.anchored, true);
    assert.equal(one.anchorTokenContainsDigest, true);
    assert.equal(one.anchorStatus, 'verified');
    assert.equal(one.anchorGenTime, TstFixture.GEN_TIME);
    assert.equal(typeof one.anchorSignerFingerprint, 'string');
    assert.ok(!one.unproven.some((reason) => reason.includes('anchor')));
  }
});

test('rfc3161-audit-untrusted：有真实令牌但没给 TSA 信任 ⇒ anchored:false + ANCHOR_UNTRUSTED', async () => {
  const { signer, receipts } = await AnchorAuditFixture.chainOf(1);
  const first = receipts[0]!;
  const anchored = AnchorAuditFixture.anchored(
    first,
    AnchorAuditFixture.tokenFor(AnchorAuditFixture.payloadOf(first)),
  );
  const verdict = AuditPacks.verify(
    AnchorAuditFixture.packOf([anchored]),
    { 'anchor-kid': signer.publicSpki() },
  );
  const one = verdict.verdicts[0]!;
  assert.equal(one.anchored, false);
  assert.equal(one.anchorVerified, false);
  assert.equal(one.anchorStatus, 'untrusted');
  assert.equal(one.anchorTokenContainsDigest, true, 'imprint 匹配应如实记录');
  assert.equal(one.anchorGenTime, TstFixture.GEN_TIME);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_UNTRUSTED'));
  assert.equal(verdict.ok, true, '锚定类问题只压合规档，不翻结构层');
  assert.equal(verdict.compliant, false);
});

test('rfc3161-audit-forged：伪造/截断令牌 ⇒ anchored:false + ANCHOR_MALFORMED（反 containment 回归）', async () => {
  const { signer, receipts } = await AnchorAuditFixture.chainOf(1);
  const first = receipts[0]!;
  const payload = AnchorAuditFixture.payloadOf(first);
  const digest = Buffer.from(ReceiptChain.hashOf(first.payload), 'hex');
  const forged = digest.toString('base64');
  const validToken = AnchorAuditFixture.tokenFor(payload);
  const truncated = Buffer.from(validToken, 'base64').subarray(0, 40).toString('base64');
  for (const token of [forged, truncated]) {
    const anchored = AnchorAuditFixture.anchored(first, token);
    const verdict = AuditPacks.verify(
      AnchorAuditFixture.packOf([anchored]),
      { 'anchor-kid': signer.publicSpki() },
      undefined,
      { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
    );
    const one = verdict.verdicts[0]!;
    assert.equal(one.anchorTokenContainsDigest, false, '没有可解析 imprint ⇒ false');
    assert.equal(one.anchored, false);
    assert.equal(one.anchorVerified, false);
    assert.equal(one.anchorStatus, 'malformed');
    assert.ok(
      verdict.problems.some((problem) => problem.code === 'ANCHOR_MALFORMED'),
      JSON.stringify(verdict.problems),
    );
    assert.equal(verdict.ok, true);
    assert.equal(verdict.compliant, false);
  }
  // 旧实现会判「令牌内嵌 digest」——这里明确证明字节确实包含，但结论仍是 malformed。
  assert.ok(Buffer.from(forged, 'base64').includes(digest));
});

test('rfc3161-audit-imprint-mismatch：签名有效但 imprint 不是本回执 ⇒ ANCHOR_IMPRINT_MISMATCH', async () => {
  const { receipts } = await AnchorAuditFixture.chainOf(1);
  const first = receipts[0]!;
  const otherPayload = AnchorAuditFixture.tokenFor(Buffer.from('some-other-receipt-payload'));
  const anchored = AnchorAuditFixture.anchored(first, otherPayload);
  const verdict = AuditPacks.verify(
    AnchorAuditFixture.packOf([anchored]),
    undefined,
    undefined,
    { kind: 'spki', publicKeyPem: rsaPublicKeyPem },
  );
  const one = verdict.verdicts[0]!;
  assert.equal(one.anchorStatus, 'imprint-mismatch');
  assert.equal(one.anchored, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_IMPRINT_MISMATCH'));
});

test('rfc3161-audit-signature-invalid：信任密钥与签名不符 ⇒ ANCHOR_SIGNATURE_INVALID', async () => {
  const { receipts } = await AnchorAuditFixture.chainOf(1);
  const first = receipts[0]!;
  const anchored = AnchorAuditFixture.anchored(
    first,
    AnchorAuditFixture.tokenFor(AnchorAuditFixture.payloadOf(first)),
  );
  const verdict = AuditPacks.verify(
    AnchorAuditFixture.packOf([anchored]),
    undefined,
    undefined,
    { kind: 'spki', publicKeyPem: otherRsaPublicKeyPem },
  );
  const one = verdict.verdicts[0]!;
  assert.equal(one.anchorStatus, 'signature-invalid');
  assert.equal(one.anchorVerified, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_SIGNATURE_INVALID'));
});

test('内存与归档复核使用同一验证器，独立时钟和信任根互不影响', async () => {
  const { signer, receipts } = await AnchorAuditFixture.chainOf(1);
  const payload = AnchorAuditFixture.payloadOf(receipts[0]!);
  const receipt = AnchorAuditFixture.anchored(receipts[0]!, AnchorAuditFixture.tokenFor(payload));
  const pack = AnchorAuditFixture.packOf([receipt]);
  const trust = { 'anchor-kid': signer.publicSpki() };
  const tsa = { kind: 'spki' as const, publicKeyPem: rsaPublicKeyPem };
  const reader = {
    exists: () => true,
    forEachLine: (_path: string, accept: (line: string) => void) => accept(JSON.stringify(receipt)),
  };
  const accepted = new AuditPackVerifier(reader, new Rfc3161Verifier(() => new Date('2030-01-01T00:00:00Z')));
  const early = new AuditPackVerifier(reader, new Rfc3161Verifier(() => new Date('2000-01-01T00:00:00Z')));
  assert.equal(accepted.verify(pack, trust, undefined, tsa).compliant, true);
  assert.equal(early.verify(pack, trust, undefined, tsa).compliant, false);
  assert.equal(accepted.verify(pack, trust, undefined, { ...tsa, publicKeyPem: otherRsaPublicKeyPem }).compliant, false);
  const rejected = early.verifyFile('file', pack.issuerId, trust, undefined, tsa);
  assert.ok(rejected.problems.some((problem) => problem.code === 'ANCHOR_TIME_INVALID'));
  const verified = accepted.verifyFile('file', pack.issuerId, trust, undefined, tsa);
  assert.ok(verified.problems.some((problem) => problem.code === 'ANCHOR_VERIFIED'));
});
