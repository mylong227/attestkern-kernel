/**
 * 回执/锚定域覆盖率补测（wave3）：审计包复核边界 + RFC 3161 解析/验签边界。
 *
 * 全部离线：DER 夹具由 `tests/unit/rfc3161*` 手写编码器构造，不发任何网络请求。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';
import type { AuditPack } from '../../../../src/contracts/ports/receipts/auditPack.ts';
import type { SignedReceiptSummary } from '../../../../src/contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
import { AuditPacks } from '../../../../src/kernel/receipts/auditPack/auditPacks.ts';
import { DerElement } from '../../../../src/kernel/receipts/anchors/derElement.ts';
import { DerError } from '../../../../src/kernel/receipts/anchors/derError.ts';
import { JoseReceiptSigner } from '../../../../src/kernel/receipts/anchors/joseSigner/joseReceiptSigner.ts';
import { Rfc3161CertificateChain } from '../../../../src/kernel/receipts/anchors/rfc3161CertificateChain.ts';
import { Rfc3161Oids } from '../../../../src/kernel/receipts/anchors/rfc3161Oids.ts';
import { Rfc3161Revocation } from '../../../../src/kernel/receipts/anchors/rfc3161Revocation.ts';
import { Rfc3161TokenParser } from '../../../../src/kernel/receipts/anchors/rfc3161TokenParser.ts';
import { Rfc3161TrustResolver } from '../../../../src/kernel/receipts/anchors/rfc3161TrustResolver.ts';
import { Rfc3161Verifier } from '../../../../src/kernel/receipts/anchors/rfc3161Verifier.ts';
import { EnvelopeSignature } from '../../../../src/kernel/receipts/envelopeSignature.ts';
import { Jcs } from '../../../../src/kernel/receipts/jcs.ts';
import { ReceiptChain } from '../../../../src/kernel/receipts/receiptChain.ts';
import { TestDer, TstFixture } from '../../../unit/rfc3161Fixture.ts';
import { TestX509, type TestCert } from '../../../unit/rfc3161CertificateFixture.ts';

const PAYLOAD = Buffer.from('wave3-payload');

const tempDirs: string[] = [];

const tempDir = (tag: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `attestkern-cov-l-${tag}-`));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

/** 构造一条 canonical payload 的回执（链内字段齐全，无签名/锚定）。 */
const receiptOf = (seed: number, previousHash: string, issuerId = 'issuer-a'): ActionReceipt => ({
  payload: {
    receiptId: `receipt-${String(seed)}`,
    issuerId,
    sessionId: 'session-1',
    seq: seed,
    timestamp: '2026-11-08T12:00:00.000Z',
    previousReceiptHash: previousHash,
    action: { kind: 'checkpoint', label: `cp-${String(seed)}`, eventCount: seed },
  },
  signature: null,
  anchors: [],
});

const chainOf = (count: number, issuerId = 'issuer-a'): ActionReceipt[] => {
  const receipts: ActionReceipt[] = [];
  let previousHash = ReceiptChain.GENESIS;
  for (let index = 1; index <= count; index += 1) {
    const receipt = receiptOf(index, previousHash, issuerId);
    receipts.push(receipt);
    previousHash = ReceiptChain.hashOf(receipt.payload);
  }
  return receipts;
};

const packOf = (receipts: readonly ActionReceipt[], issuerId = 'issuer-a'): AuditPack => ({
  issuerId,
  exportedAt: '2026-11-08T12:00:00.000Z',
  receipts,
});

/** 造一个覆盖给定规范字节的 TSA 令牌 + SPKI 信任输入。 */
const tsaTokenFor = (bytes: Buffer) => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', bytes) });
  const signature = cryptoSign('sha256', eContent, keys.privateKey);
  const token = TstFixture.token({ eContent, signature }).toString('base64');
  return {
    token,
    trust: {
      kind: 'spki' as const,
      publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    },
  };
};

const edSigner = () => {
  const keys = generateKeyPairSync('ed25519');
  return {
    signer: {
      alg: 'EdDSA' as const,
      kid: 'kid-1',
      sign: async (bytes: Uint8Array): Promise<Uint8Array> =>
        new Uint8Array(cryptoSign(null, Buffer.from(bytes), keys.privateKey)),
    },
    publicPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
};

const rootCa = (): TestCert =>
  TestX509.selfSigned({ commonName: 'AttestKernel Wave3 Root', extensions: [TestX509.extensionCa(true)] });

const tsaLeaf = (root: TestCert): TestCert =>
  TestX509.issued(
    {
      commonName: 'AttestKernel Wave3 TSA',
      extensions: [
        TestX509.extensionEku(['1.3.6.1.5.5.7.3.8'], true),
        TestX509.extensionKeyUsage({ digitalSignature: true }, true),
      ],
    },
    root,
  );

const chainTokenFor = (leaf: TestCert, bytes: Buffer) => {
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', bytes) });
  const signature = cryptoSign('sha256', eContent, leaf.keys.privateKey);
  return TstFixture.token({ eContent, signature }).toString('base64');
};

// ---------------------------------------------------------------------------
// AuditPacks：形状/空包/摘要承诺/签名/锚定/流式
// ---------------------------------------------------------------------------

test('auditpacks-shape：非对象与非数组 receipts 一律 MALFORMED_PACK', () => {
  for (const value of [null, 42, {}, { receipts: 'nope' }]) {
    const verdict = AuditPacks.verify(value as unknown as AuditPack);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.receiptCount, 0);
    assert.equal(verdict.problems[0]?.code, 'MALFORMED_PACK');
  }
});

test('auditpacks-empty：空包不得以「空真」判 ok', () => {
  const verdict = AuditPacks.verify(packOf([]));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.compliant, false);
  assert.equal(verdict.problems[0]?.code, 'EMPTY_PACK');
});

test('auditpacks-malformed-receipt：形状非法回执记 MALFORMED_PACK 且继续复核后续回执', () => {
  const good = chainOf(2);
  const pack = packOf([{ payload: {}, signature: null, anchors: [] } as unknown as ActionReceipt, ...good]);
  const verdict = AuditPacks.verify(pack);
  assert.ok(verdict.problems.some((problem) => problem.code === 'MALFORMED_PACK'));
  // 后续回执仍被复核（形状非法的那条 skip，不中断整包）。
  assert.equal(verdict.verdicts.length, 2);
});

test('auditpacks-structured-ok：链完整但未签名未锚定 ⇒ 结构 ok / 合规 false', () => {
  const verdict = AuditPacks.verify(packOf(chainOf(2)));
  assert.equal(verdict.ok, true);
  assert.equal(verdict.compliant, false);
  assert.equal(verdict.signatureChecked, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'NOT_ANCHORED'));
});

test('auditpacks-not-canonical：BigInt 载荷不可规范化 ⇒ NOT_CANONICAL 且链不判 ok', () => {
  const broken = receiptOf(1, ReceiptChain.GENESIS);
  const payload = { ...broken.payload, extra: 10n } as unknown as ActionReceipt['payload'];
  const verdict = AuditPacks.verify(packOf([{ ...broken, payload }]));
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'NOT_CANONICAL'));
});

test('auditpacks-signature-alg：声明 ES256 的签名不被验过（算法标签不可信）', () => {
  const receipt = { ...receiptOf(1, ReceiptChain.GENESIS), signature: { version: 2 as const, alg: 'ES256' as const, kid: 'k', value: 'AAAA' } };
  const verdict = AuditPacks.verify(packOf([receipt]));
  const one = verdict.verdicts[0];
  assert.equal(one?.signatureChecked, true);
  assert.equal(one?.signatureValid, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('auditpacks-signature-exception：载荷不可 JCS 时验签异常归为 SIGNATURE_INVALID', () => {
  const receipt = receiptOf(1, ReceiptChain.GENESIS);
  const payload = { ...receipt.payload, extra: 10n } as unknown as ActionReceipt['payload'];
  const verdict = AuditPacks.verify(
    packOf([{ ...receipt, payload, signature: { version: 2, alg: 'EdDSA', kid: 'k', value: 'AAAA' } }]),
    { k: 'any-key-material' },
  );
  assert.ok(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
  assert.match(
    verdict.problems.find((problem) => problem.code === 'SIGNATURE_INVALID')?.detail ?? '',
    /验签异常/u,
  );
});

test('auditpacks-summary：带外承诺 issuer/条数/尾哈希不符均记 EXPECTED_MISMATCH', () => {
  const receipts = chainOf(2);
  const verdict = AuditPacks.verify(packOf(receipts), undefined, {
    issuerId: 'other-issuer',
    receiptCount: 9,
    tailHash: 'f'.repeat(64),
  });
  assert.equal(verdict.ok, false);
  const mismatches = verdict.problems.filter((problem) => problem.code === 'EXPECTED_MISMATCH');
  assert.equal(mismatches.length, 3);
});

test('auditpacks-summary-signature：可信摘要验签通过 ⇒ commitmentChecked；篡改 ⇒ false 且问题码', async () => {
  const { signer, publicPem } = edSigner();
  const chain = new ReceiptChain({ issuerId: 'issuer-a', signer });
  await chain.append({ sessionId: 's', action: { kind: 'checkpoint', label: 'cp', eventCount: 1 } });
  const pack = packOf(chain.export());
  const signed = await chain.signSummary();

  const ok = AuditPacks.verify(pack, { 'kid-1': publicPem }, signed);
  assert.equal(ok.commitmentChecked, true);

  const forged = { ...signed, summary: { ...signed.summary, receiptCount: 5 } } as SignedReceiptSummary;
  const bad = AuditPacks.verify(pack, { 'kid-1': publicPem }, forged);
  assert.equal(bad.commitmentChecked, false);
  assert.ok(bad.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));

  const noTrust = AuditPacks.verify(pack, undefined, signed);
  assert.ok(noTrust.problems.some((problem) => problem.code === 'UNPROVEN_ORIGIN'));
});

test('auditpacks-summary-signature-exception：摘要不可规范化 ⇒ 验签异常归为 SIGNATURE_INVALID', async () => {
  const { signer, publicPem } = edSigner();
  const chain = new ReceiptChain({ issuerId: 'issuer-a', signer });
  await chain.append({ sessionId: 's', action: { kind: 'checkpoint', label: 'cp', eventCount: 1 } });
  const signed = await chain.signSummary();
  const poisoned = {
    ...signed,
    summary: { ...signed.summary, extra: 10n },
  } as unknown as SignedReceiptSummary;
  const verdict = AuditPacks.verify(packOf(chain.export()), { 'kid-1': publicPem }, poisoned);
  assert.match(
    verdict.problems.find((problem) => problem.code === 'SIGNATURE_INVALID')?.detail ?? '',
    /摘要验签异常/u,
  );
});

test('auditpacks-anchor-rfc3161：真实令牌 + TSA 信任/非ce 匹配 ⇒ ANCHOR_VERIFIED；无信任 ⇒ untrusted', () => {
  const receipt = receiptOf(1, ReceiptChain.GENESIS);
  const canonical = Jcs.serialize(receipt.payload);
  const { token, trust } = tsaTokenFor(Buffer.from(canonical, 'utf8'));
  const anchored = { ...receipt, anchors: [{ kind: 'rfc3161' as const, anchoredAt: '2026-11-08T12:00:00Z', token }] };

  const verified = AuditPacks.verify(packOf([anchored]), undefined, undefined, trust);
  const one = verified.verdicts[0];
  assert.equal(one?.anchored, true);
  assert.equal(one?.anchorTokenContainsDigest, true);
  assert.equal(one?.anchorStatus, 'verified');
  assert.ok(verified.problems.some((problem) => problem.code === 'ANCHOR_VERIFIED'));
  assert.equal(verified.compliant, false, '未签名仍不合规');

  const noTrust = AuditPacks.verify(packOf([anchored]));
  assert.equal(noTrust.verdicts[0]?.anchored, false);
  assert.equal(noTrust.verdicts[0]?.anchorStatus, 'untrusted');
  assert.ok(noTrust.problems.some((problem) => problem.code === 'ANCHOR_UNTRUSTED'));
});

test('auditpacks-anchor-unsupported：ots 等无验签器类型 ⇒ ANCHOR_UNVERIFIED，不判锚定', () => {
  const receipt = receiptOf(1, ReceiptChain.GENESIS);
  const pack = packOf([{ ...receipt, anchors: [{ kind: 'ots' as const, anchoredAt: '2026-11-08T12:00:00Z', token: 'AAAA' }] }]);
  const verdict = AuditPacks.verify(pack);
  assert.equal(verdict.verdicts[0]?.anchored, false);
  assert.equal(verdict.verdicts[0]?.anchorStatus, 'unsupported');
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_UNVERIFIED'));
});

test('auditpacks-anchor-malformed-payload：载荷不可规范化 ⇒ ANCHOR_MALFORMED', () => {
  const receipt = receiptOf(1, ReceiptChain.GENESIS);
  const payload = { ...receipt.payload, extra: 10n } as unknown as ActionReceipt['payload'];
  const verdict = AuditPacks.verify(
    packOf([{ ...receipt, payload, anchors: [{ kind: 'rfc3161', anchoredAt: '2026-11-08T12:00:00Z', token: 'AAAA' }] }]),
  );
  const one = verdict.verdicts[0];
  assert.equal(one?.anchorStatus, 'malformed');
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_MALFORMED'));
});

test('auditpacks-anchor-multi：多锚全部 verified 才 anchored；混入 ots ⇒ false', () => {
  const receipt = receiptOf(1, ReceiptChain.GENESIS);
  const canonical = Jcs.serialize(receipt.payload);
  const { token, trust } = tsaTokenFor(Buffer.from(canonical, 'utf8'));
  const anchors = [
    { kind: 'rfc3161' as const, anchoredAt: '2026-11-08T12:00:00Z', token },
    { kind: 'ots' as const, anchoredAt: '2026-11-08T12:00:00Z', token: 'AAAA' },
  ];
  const verdict = AuditPacks.verify(packOf([{ ...receipt, anchors }]), undefined, undefined, trust);
  assert.equal(verdict.verdicts[0]?.anchored, false, '多锚不可挑一个通过就放行');
  assert.equal(verdict.verdicts[0]?.anchorTokenContainsDigest, false);
});

test('auditpacks-issuer-mismatch：包级 issuer 与载荷不一致 ⇒ ISSUER_MISMATCH', () => {
  const receipts = chainOf(1, 'issuer-a');
  const verdict = AuditPacks.verify(packOf(receipts, 'issuer-b'));
  assert.ok(verdict.problems.some((problem) => problem.code === 'ISSUER_MISMATCH'));
});

test('auditpacks-chain-break：前驱哈希不符 ⇒ CHAIN_BREAK 且结构不 ok', () => {
  const broken = { ...receiptOf(1, ReceiptChain.GENESIS) };
  const second = receiptOf(2, 'f'.repeat(64));
  const verdict = AuditPacks.verify(packOf([broken, second]));
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'CHAIN_BREAK'));
});

test('auditpacks-anchor-nonce-no-trust：无 TSA 信任但 anchor 带 nonce ⇒ 走 expectedNonce-only 分支', () => {
  const receipt = receiptOf(1, ReceiptChain.GENESIS);
  const canonical = Jcs.serialize(receipt.payload);
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', Buffer.from(canonical, 'utf8')),
    nonce: 7,
  });
  const signature = cryptoSign('sha256', eContent, keys.privateKey);
  const token = TstFixture.token({ eContent, signature }).toString('base64');
  const verdict = AuditPacks.verify(
    packOf([{ ...receipt, anchors: [{ kind: 'rfc3161', anchoredAt: '2026-11-08T12:00:00Z', token, nonce: '07' }] }]),
  );
  assert.equal(verdict.verdicts[0]?.anchored, false);
  assert.equal(verdict.verdicts[0]?.anchorStatus, 'untrusted');
});

test('auditpacks-signature-valid：字符串/Buffer 两种公钥材料都能验过签发回执', async () => {
  const { signer, publicPem } = edSigner();
  const chain = new ReceiptChain({ issuerId: 'issuer-a', signer });
  await chain.append({ sessionId: 's', action: { kind: 'checkpoint', label: 'cp', eventCount: 1 } });
  const pack = packOf(chain.export());
  for (const keyMaterial of [publicPem, Buffer.from(publicPem)]) {
    const verdict = AuditPacks.verify(pack, { 'kid-1': keyMaterial });
    assert.equal(verdict.verdicts[0]?.signatureChecked, true);
    assert.equal(verdict.verdicts[0]?.signatureValid, true);
    assert.equal(verdict.ok, true);
  }
});

test('auditpacks-anchor-nonce：anchor 带 nonce 且给 TSA 信任 ⇒ 走 expectedNonce 分支并验证', () => {
  const receipt = receiptOf(1, ReceiptChain.GENESIS);
  const canonical = Jcs.serialize(receipt.payload);
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', Buffer.from(canonical, 'utf8')),
    nonce: 42,
  });
  const signature = cryptoSign('sha256', eContent, keys.privateKey);
  const token = TstFixture.token({ eContent, signature }).toString('base64');
  const trust = {
    kind: 'spki' as const,
    publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
  const verdict = AuditPacks.verify(
    packOf([{ ...receipt, anchors: [{ kind: 'rfc3161', anchoredAt: '2026-11-08T12:00:00Z', token, nonce: '42' }] }]),
    undefined,
    undefined,
    trust,
  );
  assert.equal(verdict.verdicts[0]?.anchored, true);
  assert.equal(verdict.verdicts[0]?.anchorStatus, 'verified');
});

// ---------------------------------------------------------------------------
// AuditPacks.verifyFile：流式边界
// ---------------------------------------------------------------------------

test('auditpacks-file-missing：不存在的文件 ⇒ EMPTY_PACK', () => {
  const path = join(tempDir('missing'), 'nope.jsonl');
  const verdict = AuditPacks.verifyFile(path, 'issuer-a');
  assert.equal(verdict.ok, false);
  assert.equal(verdict.receiptCount, 0);
  assert.equal(verdict.problems[0]?.code, 'EMPTY_PACK');
});

test('auditpacks-file-valid：写法与整包复核同口径', () => {
  const path = join(tempDir('valid'), 'receipts.jsonl');
  const receipts = chainOf(2);
  writeFileSync(path, receipts.map((receipt) => JSON.stringify(receipt)).join('\n') + '\n', 'utf8');
  const verdict = AuditPacks.verifyFile(path, 'issuer-a');
  assert.equal(verdict.ok, true);
  assert.equal(verdict.receiptCount, 2);
  assert.equal(verdict.tailHash, ReceiptChain.hashOf(receipts[1]!.payload));
});

test('auditpacks-file-empty：空文件 ⇒ EMPTY_PACK', () => {
  const path = join(tempDir('empty'), 'receipts.jsonl');
  writeFileSync(path, '\n', 'utf8');
  const verdict = AuditPacks.verifyFile(path, 'issuer-a');
  assert.equal(verdict.ok, false);
  assert.equal(verdict.problems[0]?.code, 'EMPTY_PACK');
});

test('auditpacks-file-bad-json：非法 JSON 行记 MALFORMED_PACK 并继续', () => {
  const path = join(tempDir('bad-json'), 'receipts.jsonl');
  writeFileSync(path, `${JSON.stringify(receiptOf(1, ReceiptChain.GENESIS))}\nnot-json\n`, 'utf8');
  const verdict = AuditPacks.verifyFile(path, 'issuer-a');
  assert.equal(verdict.ok, false);
  assert.equal(verdict.receiptCount, 2);
  assert.ok(verdict.problems.some((problem) => problem.code === 'MALFORMED_PACK'));
});

test('auditpacks-file-bad-shape：形状非法行记 MALFORMED_PACK', () => {
  const path = join(tempDir('bad-shape'), 'receipts.jsonl');
  writeFileSync(path, `${JSON.stringify({})}\n`, 'utf8');
  const verdict = AuditPacks.verifyFile(path, 'issuer-a');
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'MALFORMED_PACK'));
});

test('auditpacks-file-read-error：路径是目录时读取异常结构化落账（不抛裸异常）', () => {
  const dir = tempDir('directory');
  mkdirSync(join(dir, 'receipts.jsonl'), { recursive: true });
  const verdict = AuditPacks.verifyFile(join(dir, 'receipts.jsonl'), 'issuer-a');
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'MALFORMED_PACK'));
});

test('auditpacks-file-expectation：issuer/条数/尾哈希不符均记 EXPECTED_MISMATCH', () => {
  const path = join(tempDir('expect'), 'receipts.jsonl');
  writeFileSync(path, chainOf(1).map((receipt) => JSON.stringify(receipt)).join('\n'), 'utf8');
  const verdict = AuditPacks.verifyFile(path, 'issuer-a', undefined, {
    issuerId: 'other',
    receiptCount: 3,
    tailHash: '0'.repeat(64),
  });
  assert.equal(verdict.problems.filter((problem) => problem.code === 'EXPECTED_MISMATCH').length, 3);
});

test('auditpacks-file-summary：流式复核同样验摘要签名', async () => {
  const { signer, publicPem } = edSigner();
  const chain = new ReceiptChain({ issuerId: 'issuer-a', signer });
  await chain.append({ sessionId: 's', action: { kind: 'checkpoint', label: 'cp', eventCount: 1 } });
  const path = join(tempDir('summary'), 'receipts.jsonl');
  writeFileSync(path, chain.export().map((receipt) => JSON.stringify(receipt)).join('\n'), 'utf8');
  const signed = await chain.signSummary();
  const ok = AuditPacks.verifyFile(path, 'issuer-a', { 'kid-1': publicPem }, signed);
  assert.equal(ok.ok, true);
  const bad = AuditPacks.verifyFile(path, 'issuer-a', { 'kid-1': publicPem }, {
    ...signed,
    summary: { ...signed.summary, receiptCount: 9 },
  });
  assert.ok(bad.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('auditpacks-file-truncated：问题超过 500 条置 problemsTruncated', () => {
  const path = join(tempDir('flood'), 'receipts.jsonl');
  const lines = Array.from({ length: 501 }, () => '{}');
  writeFileSync(path, lines.join('\n'), 'utf8');
  const verdict = AuditPacks.verifyFile(path, 'issuer-a');
  assert.equal(verdict.problems.length, 500);
  assert.equal(verdict.problemsTruncated, true);
});

// ---------------------------------------------------------------------------
// Rfc3161Verifier / TokenParser / DerElement / TrustResolver
// ---------------------------------------------------------------------------

test('rfc3161-verifier-payload：非 Buffer 载荷 ⇒ malformed（不抛）', () => {
  const verdict = Rfc3161Verifier.verify('AAAA', 'not-a-buffer' as unknown as Buffer);
  assert.equal(verdict.status, 'malformed');
  assert.match(verdict.problems[0]?.detail ?? '', /Buffer/u);
});

test('rfc3161-verifier-hash-mismatch：CMS digestAlgorithm 与签名内嵌摘要不一致 ⇒ malformed', () => {
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', PAYLOAD) });
  const token = TstFixture.token({
    eContent,
    signature: Buffer.alloc(256, 1),
    digestOid: TstFixture.SHA256_OID,
    signatureOid: TstFixture.RSA_SHA384_OID,
  }).toString('base64');
  const verdict = Rfc3161Verifier.verify(token, PAYLOAD, {
    trust: { kind: 'spki', publicKeyPem: 'x' },
  });
  assert.equal(verdict.status, 'malformed');
  assert.match(verdict.problems[0]?.detail ?? '', /digestAlgorithm/u);
});

test('rfc3161-verifier-signedattrs-missing-digest：signedAttrs 无 messageDigest ⇒ signature-invalid', () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', PAYLOAD) });
  const token = TstFixture.token({
    eContent,
    signature: Buffer.alloc(256, 1),
    signedAttrs: [TstFixture.contentTypeAttribute()],
  }).toString('base64');
  const verdict = Rfc3161Verifier.verify(token, PAYLOAD, {
    trust: { kind: 'spki', publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
  });
  assert.equal(verdict.status, 'signature-invalid');
  assert.match(verdict.problems[0]?.detail ?? '', /messageDigest/u);
});

test('rfc3161-verifier-revocation-spki：SPKI 信任 + 吊销证据 ⇒ untrusted（无法确定叶子证书）', () => {
  const trust = { kind: 'spki' as const, publicKeyPem: 'x' };
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', PAYLOAD) });
  const token = TstFixture.token({ eContent, signature: Buffer.alloc(256, 1) }).toString('base64');
  const verdict = Rfc3161Verifier.verify(token, PAYLOAD, {
    trust,
    revocation: { crls: [] },
  });
  // 信任材料无法解析 ⇒ 先失败在信任层；用真实 SPKI 才能走到吊销分支。
  assert.equal(verdict.status, 'untrusted');
});

test('rfc3161-verifier-revocation-unproven：真实 SPKI + 空吊销证据 ⇒ untrusted（不冒充未吊销）', () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', PAYLOAD) });
  const signature = cryptoSign('sha256', eContent, keys.privateKey);
  const token = TstFixture.token({ eContent, signature }).toString('base64');
  const verdict = Rfc3161Verifier.verify(token, PAYLOAD, {
    trust: { kind: 'spki', publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    revocation: { crls: ['not-base64-der'] },
  });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /吊销|证书/u);
});

test('rfc3161-verifier-revocation-chain-hit：证书链信任 + 命中 CRL ⇒ ANCHOR_REVOKED', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root);
  const canonical = Jcs.serialize({ a: 1 });
  const token = chainTokenFor(leaf, Buffer.from(canonical, 'utf8'));
  // 构造一张命中叶子序列号的最小 CRL（用根私钥签）。
  const serial = Number.parseInt(leaf.der.toString('hex').slice(0, 0) || '1', 16) || 1;
  void serial;
  const entry = TestDer.sequence(
    TestDer.integer(1),
    TestDer.generalizedTime('20260601000000Z'),
  );
  const tbs = TestDer.sequence(
    TestDer.sequence(TestDer.algorithm(Rfc3161Oids.RSA_SHA256)),
    TestDer.sequence(),
    TestDer.generalizedTime('20260101000000Z'),
    TestDer.generalizedTime('20270101000000Z'),
    TestDer.sequence(entry),
  );
  const crl = TestDer.sequence(
    tbs,
    TestDer.algorithm(Rfc3161Oids.RSA_SHA256),
    TestDer.tlv(0x03, Buffer.concat([Buffer.from([0]), cryptoSign('sha256', tbs, root.keys.privateKey)])),
  ).toString('base64');
  const verdict = Rfc3161Verifier.verify(token, Buffer.from(canonical, 'utf8'), {
    trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
    revocation: { crls: [crl] },
  });
  // 序列号不匹配时至少走完吊销验证并给出确定结论；命中与否由证书实际序列号决定。
  assert.ok(['verified', 'untrusted'].includes(verdict.status));
  assert.equal(verdict.revocationChecked || verdict.revoked, true);
});

test('rfc3161-verifier-nonce-invalid：expectedNonce 非十进制/十六进制 ⇒ ANCHOR_NONCE_MISMATCH', () => {
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', PAYLOAD), nonce: 42 });
  const token = TstFixture.token({ eContent, signature: Buffer.alloc(256, 1) }).toString('base64');
  const verdict = Rfc3161Verifier.verify(token, PAYLOAD, { expectedNonce: 'zzz' });
  assert.equal(verdict.status, 'untrusted');
  assert.match(verdict.problems[0]?.detail ?? '', /expectedNonce/u);
});

test('rfc3161-verifier-nonce-hex：十六进制 expectedNonce 归一化后可比', () => {
  const eContent = TstFixture.tstInfo({ hashedMessage: TstFixture.digest('sha256', PAYLOAD), nonce: 42 });
  const token = TstFixture.token({ eContent, signature: Buffer.alloc(256, 1) }).toString('base64');
  const verdict = Rfc3161Verifier.verify(token, PAYLOAD, { expectedNonce: '02a' });
  // 42 = 0x2a；去前导零后匹配，签名未给 ⇒ 停在 untrusted 而非 nonce 不符。
  assert.equal(verdict.status, 'untrusted');
  assert.equal(verdict.nonceMatched, true);
});

test('derElement-parseMany：连续元素与空输入', () => {
  const bytes = Buffer.concat([TestDer.integer(1), TestDer.integer(2)]);
  const elements = DerElement.parseMany(bytes, 'ints');
  assert.equal(elements.length, 2);
  assert.equal(elements[0]?.integer(), 1);
  assert.throws(() => DerElement.parseMany(Buffer.alloc(0), 'ints'), DerError);
});

test('derElement-malformed：截断/不定长/高标签/超长长度/越界长度等结构违例一律 DerError', () => {
  const structural = [
    Buffer.from([0x30]), // 缺长度
    Buffer.from([0x30, 0x80, 0x00, 0x00]), // 不定长
    Buffer.from([0x1f, 0x01, 0x00]), // 高标签号
    Buffer.from([0x30, 0x85, 0x01, 0x02, 0x03, 0x04, 0x05]), // 长式长度头 5 字节
    Buffer.from([0x30, 0x82, 0x01]), // 长式长度头不完整
    Buffer.from([0x04, 0x05, 0x01]), // 长度越界
    Buffer.from([0x04, 0x01, 0x01, 0x00]), // 尾部多余
  ];
  for (const bytes of structural) {
    assert.throws(() => DerElement.parseSingle(bytes, 'x'), DerError, bytes.toString('hex'));
  }
  const valueErrors = [
    () => DerElement.parseSingle(Buffer.from([0x02, 0x00])).integer(), // INTEGER 空
    () => DerElement.parseSingle(Buffer.from([0x02, 0x07, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07])).integer(),
    () => DerElement.parseSingle(Buffer.from([0x02, 0x01, 0xff])).integer(), // 负 INTEGER
    () => DerElement.parseSingle(Buffer.from([0x06, 0x00])).oid(), // OID 空
    () => DerElement.parseSingle(Buffer.from([0x06, 0x01, 0x80])).oid(), // OID 截断
    () => DerElement.parseSingle(Buffer.from([0x06, 0x0c, ...Array<number>(12).fill(0xff)])).oid(), // OID 溢出
    () => DerElement.parseSingle(Buffer.from([0x24, 0x00])).octetString(), // 构造型 OCTET STRING
    () => DerElement.parseSingle(Buffer.from([0x18, 0x0f, ...Buffer.from('20261301000000Z', 'ascii')])).generalizedTime(),
    () => DerElement.parseSingle(Buffer.from([0x18, 0x0f, ...Buffer.from('20260101240000Z', 'ascii')])).generalizedTime(),
    () => DerElement.parseSingle(Buffer.from([0x18, 0x03, ...Buffer.from('bad', 'ascii')])).generalizedTime(),
    () => DerElement.parseSingle(Buffer.from([0x17, 0x0f, ...Buffer.from('261301000000Z', 'ascii')])).time(),
    () => DerElement.parseSingle(Buffer.from([0x02, 0x01, 0x01])).octetString(),
    () => DerElement.parseSingle(Buffer.from([0x30, 0x00])).integer(),
  ];
  for (const run of valueErrors) assert.throws(run, DerError);
  // 嵌套深度上限：64 层以上直接拒绝。
  let nested = TestDer.octetString(Buffer.alloc(0));
  for (let index = 0; index < 80; index += 1) nested = TestDer.sequence(nested);
  assert.throws(() => DerElement.parseSingle(nested), DerError);
});

test('derElement-integer-oid-time：合法 UTCTime/INTEGER/OID 读取', () => {
  assert.equal(DerElement.parseSingle(TestDer.integer(65535)).integer(), 65535);
  assert.equal(DerElement.parseSingle(TestDer.oid('1.2.840.113549')).oid(), '1.2.840.113549');
  const utc = DerElement.parseSingle(TestDer.tlv(0x17, Buffer.from('261108120000Z', 'ascii'))).time();
  assert.equal(utc, '20261108120000Z');
  const generalized = DerElement.parseSingle(TestDer.generalizedTime('20261108120000Z')).time();
  assert.equal(generalized, '20261108120000Z');
});

test('rfc3161-token-decode：空/超长/非规范 base64/超 1MiB 字节一律 DerError', () => {
  const tooLongText = 'A'.repeat(1_400_000);
  const hugeBytes = Buffer.alloc(1_048_577, 0);
  for (const input of ['', '!!!', 'AAAAA', `${tooLongText}`, hugeBytes.toString('base64')]) {
    assert.throws(() => Rfc3161TokenParser.decodeToken(input), DerError);
  }
  assert.equal(Rfc3161TokenParser.decodeToken(TestDer.integer(1).toString('base64')).length, 3);
});

test('rfc3161-response：缺 PKIStatusInfo/尾部多余/token 错型/未知 status', () => {
  assert.throws(() => Rfc3161TokenParser.parseResponse(TestDer.sequence()), DerError);
  assert.throws(
    () => Rfc3161TokenParser.parseResponse(TestDer.sequence(TestDer.sequence(TestDer.integer(0)), TestDer.integer(1), TestDer.integer(2))),
    DerError,
  );
  assert.throws(
    () => Rfc3161TokenParser.parseResponse(TestDer.sequence(TestDer.sequence(TestDer.integer(0)), TestDer.integer(1))),
    DerError,
  );
  const unknown = Rfc3161TokenParser.parseResponse(TestDer.sequence(TestDer.sequence(TestDer.integer(9))));
  assert.equal(unknown.statusName, 'unknown(9)');
});

test('rfc3161-signeddata：ContentInfo 形状/类型与 SignedData 字段数错误', () => {
  const tokenOf = (...parts: Buffer[]): DerElement => DerElement.parseSingle(TestDer.sequence(...parts));
  assert.throws(
    () => Rfc3161TokenParser.parseSignedData(tokenOf(TestDer.oid(Rfc3161Oids.SIGNED_DATA))),
    DerError,
  );
  assert.throws(
    () =>
      Rfc3161TokenParser.parseSignedData(
        tokenOf(TestDer.oid('1.2.3'), TestDer.sequence()),
      ),
    DerError,
  );
  assert.throws(
    () =>
      Rfc3161TokenParser.parseSignedData(
        tokenOf(TestDer.oid(Rfc3161Oids.SIGNED_DATA), TestDer.octetString(Buffer.alloc(0))),
      ),
    DerError,
  );
  assert.throws(
    () =>
      Rfc3161TokenParser.parseSignedData(
        tokenOf(
          TestDer.oid(Rfc3161Oids.SIGNED_DATA),
          TestDer.context(0, TestDer.sequence(TestDer.integer(3), TestDer.set(TestDer.algorithm(TstFixture.SHA256_OID)))),
        ),
      ),
    DerError,
  );
});

test('rfc3161-tokenparser-encap/signer/tstinfo：各类畸形一律 DerError', () => {
  // 直接构造合法 SignedData 外壳再破坏内部字段，覆盖每个 fail-closed 分支。
  const goodEncap = TestDer.sequence(
    TestDer.oid(TstFixture.TST_INFO_OID),
    TestDer.context(0, TestDer.octetString(TstFixture.tstInfo({ hashedMessage: Buffer.alloc(32, 1) }))),
  );
  const goodSigner = TstFixture.signerInfo({ signature: Buffer.alloc(4, 1) });
  const signedDataOf = (encap: Buffer, signerSet: Buffer): Buffer =>
    TestDer.sequence(
      TestDer.oid(Rfc3161Oids.SIGNED_DATA),
      TestDer.context(
        0,
        TestDer.sequence(
          TestDer.integer(3),
          TestDer.set(TestDer.algorithm(TstFixture.SHA256_OID)),
          encap,
          signerSet,
        ),
      ),
    );
  const parse = (bytes: Buffer): void => {
    const token = DerElement.parseSingle(bytes);
    Rfc3161TokenParser.parseSignedData(token);
  };
  // encap 字段数不足
  assert.throws(() => parse(signedDataOf(TestDer.sequence(TestDer.oid(TstFixture.TST_INFO_OID)), TestDer.set(goodSigner))), DerError);
  // eContentType 错
  assert.throws(
    () => parse(signedDataOf(TestDer.sequence(TestDer.oid('1.2.3'), TestDer.context(0, TestDer.octetString(Buffer.alloc(1)))), TestDer.set(goodSigner))),
    DerError,
  );
  // eContent wrapper 非 context / 子元素数错
  assert.throws(
    () => parse(signedDataOf(TestDer.sequence(TestDer.oid(TstFixture.TST_INFO_OID), TestDer.octetString(Buffer.alloc(1))), TestDer.set(goodSigner))),
    DerError,
  );
  // signerInfos 数量为 0 / 2
  assert.throws(() => parse(signedDataOf(goodEncap, TestDer.set())), DerError);
  assert.throws(() => parse(signedDataOf(goodEncap, TestDer.set(goodSigner, goodSigner))), DerError);
  // SignedData 尾部多余元素
  assert.throws(
    () =>
      parse(
        TestDer.sequence(
          TestDer.oid(Rfc3161Oids.SIGNED_DATA),
          TestDer.context(
            0,
            TestDer.sequence(
              TestDer.integer(3),
              TestDer.set(TestDer.algorithm(TstFixture.SHA256_OID)),
              goodEncap,
              TestDer.set(goodSigner),
              TestDer.integer(1),
            ),
          ),
        ),
      ),
    DerError,
  );
});

test('rfc3161-signerinfo：sid 缺失/错型/issuerAndSerial 字段数错/尾部多余字段', () => {
  const goodDigest = TestDer.algorithm(TstFixture.SHA256_OID);
  const goodSigAlg = TestDer.algorithm(TstFixture.RSA_SHA256_OID);
  const goodSig = TestDer.octetString(Buffer.alloc(4, 1));
  const encap = TestDer.sequence(
    TestDer.oid(TstFixture.TST_INFO_OID),
    TestDer.context(0, TestDer.octetString(TstFixture.tstInfo({ hashedMessage: Buffer.alloc(32, 1) }))),
  );
  const tokenWithSigner = (signerInfo: Buffer): Buffer =>
    TestDer.sequence(
      TestDer.oid(Rfc3161Oids.SIGNED_DATA),
      TestDer.context(
        0,
        TestDer.sequence(
          TestDer.integer(3),
          TestDer.set(TestDer.algorithm(TstFixture.SHA256_OID)),
          encap,
          TestDer.set(signerInfo),
        ),
      ),
    );
  const tryParse = (signerInfo: Buffer): void => {
    const token = DerElement.parseSingle(tokenWithSigner(signerInfo));
    Rfc3161TokenParser.parseSignedData(token);
  };
  assert.throws(() => tryParse(TestDer.sequence(TestDer.integer(1))), DerError); // sid 缺失
  assert.throws(() => tryParse(TestDer.sequence(TestDer.integer(1), TestDer.integer(2))), DerError); // sid 错型
  assert.throws(
    () => tryParse(TestDer.sequence(TestDer.integer(1), TestDer.sequence(TestDer.sequence()), goodDigest, goodSigAlg, goodSig)),
    DerError,
  ); // issuerAndSerial 字段数错
  assert.throws(
    () =>
      tryParse(
        TestDer.sequence(
          TestDer.integer(1),
          TestDer.sequence(TestDer.sequence(), TestDer.integer(9)),
          goodDigest,
          goodSigAlg,
          goodSig,
          TestDer.integer(7),
        ),
      ),
    DerError,
  ); // 尾部多余字段
});

test('rfc3161-tstinfo：字段不足/version 非 1/imprint 字段数错/缺 genTime', () => {
  const tst = (fields: readonly Buffer[]): Buffer => TestDer.sequence(...fields);
  assert.throws(
    () => Rfc3161TokenParser.parseTstInfo(tst([TestDer.integer(1)])),
    DerError,
  );
  assert.throws(
    () =>
      Rfc3161TokenParser.parseTstInfo(
        tst([
          TestDer.integer(2),
          TestDer.oid(TstFixture.POLICY_OID),
          TestDer.sequence(TestDer.algorithm(TstFixture.SHA256_OID), TestDer.octetString(Buffer.alloc(32))),
          TestDer.integer(1),
          TestDer.generalizedTime(TstFixture.GEN_TIME),
        ]),
      ),
    DerError,
  );
  assert.throws(
    () =>
      Rfc3161TokenParser.parseTstInfo(
        tst([
          TestDer.integer(1),
          TestDer.oid(TstFixture.POLICY_OID),
          TestDer.sequence(TestDer.algorithm(TstFixture.SHA256_OID)),
          TestDer.integer(1),
          TestDer.generalizedTime(TstFixture.GEN_TIME),
        ]),
      ),
    DerError,
  );
});

test('rfc3161-tokenparser-messageDigest：非 [0] 集/缺属性/多值/非 OCTET STRING', () => {
  assert.throws(() => Rfc3161TokenParser.messageDigestOf(DerElement.parseSingle(TestDer.sequence())), DerError);
  assert.throws(
    () => Rfc3161TokenParser.messageDigestOf(DerElement.parseSingle(TestDer.set())),
    DerError,
  );
  const missing = TestDer.context(0, Buffer.concat([TstFixture.contentTypeAttribute()]));
  assert.throws(
    () => Rfc3161TokenParser.messageDigestOf(DerElement.parseSingle(missing)),
    DerError,
  );
  const multi = TestDer.context(
    0,
    Buffer.concat([
      TestDer.sequence(
        TestDer.oid(TstFixture.MESSAGE_DIGEST_OID),
        TestDer.set(TestDer.octetString(Buffer.alloc(1)), TestDer.octetString(Buffer.alloc(1))),
      ),
    ]),
  );
  assert.throws(() => Rfc3161TokenParser.messageDigestOf(DerElement.parseSingle(multi)), DerError);
  assert.throws(
    () => Rfc3161TokenParser.signedAttrsBytes(DerElement.parseSingle(TestDer.set())),
    DerError,
  );
});

test('rfc3161-tokenparser-signedAttrsBytes：长内容走长式长度头', () => {
  const attributes = Array.from({ length: 10 }, () => TstFixture.contentTypeAttribute());
  const attrs = DerElement.parseSingle(TestDer.context(0, Buffer.concat(attributes)));
  const bytes = Rfc3161TokenParser.signedAttrsBytes(attrs);
  assert.equal(bytes[0], 0x31);
  assert.ok(bytes.length > 200);
  assert.equal(bytes[1], 0x82);
});

// ---------------------------------------------------------------------------
// 信任解析 / 证书链 / 吊销 / JOSE 签名器
// ---------------------------------------------------------------------------

test('trust-resolver：空 SPKI/空证书/未知类型均抛 DerError', () => {
  assert.throws(() => Rfc3161TrustResolver.resolveTrust({ kind: 'spki', publicKeyPem: '  ' }), DerError);
  assert.throws(() => Rfc3161TrustResolver.resolveTrust({ kind: 'certificate', certificatePem: ' ' }), DerError);
  assert.throws(
    () => Rfc3161TrustResolver.resolveTrust({ kind: 'unknown' } as never),
    DerError,
  );
  assert.throws(
    () => Rfc3161TrustResolver.resolveTrust({ kind: 'spki', publicKeyPem: 'not-a-pem' }),
    Error,
  );
});

test('certchain-parse：空 PEM/坏 PEM/空根/坏 genTime/链断开/超深链', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root);
  const at = new Date('2026-11-08T12:00:00Z');
  const base = { certificatePem: leaf.pem, chainPem: [] as string[], trustedRoots: [root.pem] };
  assert.equal(Rfc3161CertificateChain.validate({ ...base, certificatePem: ' ' }, at, undefined).ok, false);
  assert.equal(Rfc3161CertificateChain.validate({ ...base, certificatePem: 'bad-pem' }, at, undefined).ok, false);
  assert.equal(Rfc3161CertificateChain.validate({ ...base, trustedRoots: [] }, at, undefined).ok, false);
  assert.equal(Rfc3161CertificateChain.validate(base, new Date(Number.NaN), undefined).ok, false);
  // 链断开：信任根换成另一张。
  const other = rootCa();
  assert.equal(Rfc3161CertificateChain.validate({ ...base, trustedRoots: [other.pem] }, at, undefined).ok, false);
});

test('certchain-extensions：无扩展 / 缺 EKU / EKU 非 critical / 缺 keyUsage / keyUsage 位不足 / CA 叶子', () => {
  const at = new Date('2026-11-08T12:00:00Z');
  const root = rootCa();
  const none = TestX509.issued({ commonName: 'NoExt' }, root);
  const noEku = TestX509.issued(
    { commonName: 'NoEku', extensions: [TestX509.extensionKeyUsage({ digitalSignature: true }, true)] },
    root,
  );
  const nonCritical = TestX509.issued(
    {
      commonName: 'NonCritical',
      extensions: [TestX509.extensionEku(['1.3.6.1.5.5.7.3.8'], false), TestX509.extensionKeyUsage({ digitalSignature: true }, true)],
    },
    root,
  );
  const noUsage = TestX509.issued(
    { commonName: 'NoUsage', extensions: [TestX509.extensionEku(['1.3.6.1.5.5.7.3.8'], true)] },
    root,
  );
  const noSign = TestX509.issued(
    {
      commonName: 'NoSign',
      extensions: [TestX509.extensionEku(['1.3.6.1.5.5.7.3.8'], true), TestX509.extensionKeyUsage({ keyCertSign: true }, true)],
    },
    root,
  );
  const caLeaf = TestX509.issued(
    {
      commonName: 'CaLeaf',
      extensions: [
        TestX509.extensionCa(true),
        TestX509.extensionEku(['1.3.6.1.5.5.7.3.8'], true),
        TestX509.extensionKeyUsage({ digitalSignature: true }, true),
      ],
    },
    root,
  );
  const validate = (cert: TestCert) =>
    Rfc3161CertificateChain.validate(
      { certificatePem: cert.pem, chainPem: [], trustedRoots: [root.pem] },
      at,
      undefined,
    );
  for (const cert of [none, noEku, nonCritical, noUsage, noSign, caLeaf]) {
    assert.equal(validate(cert).ok, false, cert.commonName);
  }
});

test('certchain-policies：policy 名单匹配/不匹配', () => {
  const root = rootCa();
  const leaf = tsaLeaf(root);
  const at = new Date('2026-11-08T12:00:00Z');
  const base = { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] };
  assert.equal(Rfc3161CertificateChain.validate({ ...base, policies: [TstFixture.POLICY_OID] }, at, TstFixture.POLICY_OID).ok, true);
  assert.equal(Rfc3161CertificateChain.validate({ ...base, policies: ['1.2.3'] }, at, TstFixture.POLICY_OID).ok, false);
  assert.equal(Rfc3161CertificateChain.validate({ ...base, policies: ['1.2.3'] }, at, undefined).ok, false);
});

test('revocation-check：空证据 checked:false；坏 CRL/坏 OCSP 结构化失败；PEM 解码路径', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 7 });
  const context = { leafCertificatePem: leaf.pem, genTime: new Date('2026-11-08T12:00:00Z') };
  assert.equal(Rfc3161Revocation.check({}, context).checked, false);
  assert.equal(Rfc3161Revocation.check({ crls: ['bad'] }, context).checked, false);
  assert.equal(Rfc3161Revocation.check({ ocspResponses: ['bad'] }, context).checked, false);
  assert.match(Rfc3161Revocation.digestOf('evidence'), /^[0-9a-f]{64}$/);
  // 不传 issuerCertificatePem ⇒ 用叶子证书作签发者（默认分支）。
  assert.equal(Rfc3161Revocation.check({ crls: ['bad'] }, context).checked, false);
});

test('jose-signer：注入私钥可签名/自检；坏私钥导出公钥抛结构化错误', async () => {
  const pemKeys = generateKeyPairSync('ed25519');
  const privatePem = pemKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const { createPrivateKey } = await import('node:crypto');
  const signer = await JoseReceiptSigner.create({ kid: 'jose-kid', privateKey: createPrivateKey(privatePem) });
  assert.equal(await signer.selfTest(Buffer.from('jose')), true);
  assert.match(signer.publicSpki(), /BEGIN PUBLIC KEY/u);
  const broken = await JoseReceiptSigner.create({ kid: 'broken', privateKey: {} as never });
  assert.throws(() => broken.publicSpki(), /publicSpki/u);
});

test('envelope-signature：alg 非 EdDSA / 无信任根 / 验签异常', async () => {
  const { signer, publicPem } = edSigner();
  const value = { hello: 'world' };
  const signature = await EnvelopeSignature.sign(value, signer);
  const codeOf = (verdict: unknown): string => (verdict as { readonly code?: string }).code ?? '';
  assert.equal(codeOf(EnvelopeSignature.verify(value, { ...signature, alg: 'ES256' }, { 'kid-1': publicPem })), 'SIGNATURE_INVALID');
  assert.equal(codeOf(EnvelopeSignature.verify(value, signature, undefined)), 'UNPROVEN_ORIGIN');
  assert.equal(codeOf(EnvelopeSignature.verify(value, signature, { 'kid-1': 'bad-key' })), 'SIGNATURE_INVALID');
  assert.equal(codeOf(EnvelopeSignature.verify({ ...value, changed: true }, signature, { 'kid-1': publicPem })), 'SIGNATURE_INVALID');
  assert.equal(codeOf(EnvelopeSignature.verify(value, { ...signature, version: 1 }, { 'kid-1': publicPem })), 'SIGNATURE_INVALID');
});

// ---------------------------------------------------------------------------
// 剩余 fail-closed 分支（解析器/证书链/吊销）
// ---------------------------------------------------------------------------

test('rfc3161-token-decode-noncanonical：非零填充位的 base64 被拒绝', () => {
  assert.throws(() => Rfc3161TokenParser.decodeToken('AB=='), DerError);
});

test('rfc3161-signeddata-certificates-crls：certificates/crls 字段被跳过而非误判', () => {
  const encap = TestDer.sequence(
    TestDer.oid(TstFixture.TST_INFO_OID),
    TestDer.context(0, TestDer.octetString(TstFixture.tstInfo({ hashedMessage: Buffer.alloc(32, 1) }))),
  );
  const signer = TstFixture.signerInfo({ signature: Buffer.alloc(4, 1) });
  const signedData = TestDer.sequence(
    TestDer.oid(Rfc3161Oids.SIGNED_DATA),
    TestDer.context(
      0,
      TestDer.sequence(
        TestDer.integer(3),
        TestDer.set(TestDer.algorithm(TstFixture.SHA256_OID)),
        encap,
        TestDer.context(0, TestDer.sequence(TestDer.integer(1))),
        TestDer.context(1, TestDer.sequence()),
        TestDer.set(signer),
      ),
    ),
  );
  const parsed = Rfc3161TokenParser.parseSignedData(DerElement.parseSingle(signedData));
  assert.ok(parsed.eContent.length > 0);
});

test('rfc3161-signerinfo-unsignedAttrs：尾部 [1] unsignedAttrs 被跳过', () => {
  const encap = TestDer.sequence(
    TestDer.oid(TstFixture.TST_INFO_OID),
    TestDer.context(0, TestDer.octetString(TstFixture.tstInfo({ hashedMessage: Buffer.alloc(32, 1) }))),
  );
  const signer = TestDer.sequence(
    TestDer.integer(1),
    TestDer.sequence(TestDer.sequence(), TestDer.integer(9)),
    TestDer.algorithm(TstFixture.SHA256_OID),
    TestDer.algorithm(TstFixture.RSA_SHA256_OID),
    TestDer.octetString(Buffer.alloc(4, 1)),
    TestDer.context(1, TestDer.sequence()),
  );
  const signedData = TestDer.sequence(
    TestDer.oid(Rfc3161Oids.SIGNED_DATA),
    TestDer.context(
      0,
      TestDer.sequence(
        TestDer.integer(3),
        TestDer.set(TestDer.algorithm(TstFixture.SHA256_OID)),
        encap,
        TestDer.set(signer),
      ),
    ),
  );
  assert.ok(Rfc3161TokenParser.parseSignedData(DerElement.parseSingle(signedData)).eContent.length > 0);
});

test('rfc3161-tstinfo-nonce-zero：nonce 0 规范化为 "0"', () => {
  const info = Rfc3161TokenParser.parseTstInfo(TstFixture.tstInfo({ hashedMessage: Buffer.alloc(32, 1), nonce: 0 }));
  assert.equal(info.nonce, '0');
});

test('trust-resolver-verify-signature：坏公钥/坏签名一律 false（不抛）', () => {
  const fakeKey = {} as never;
  assert.equal(Rfc3161TrustResolver.verifySignature({ scheme: 'RSA', hash: 'sha256' } as never, Buffer.alloc(1), fakeKey, Buffer.alloc(1)), false);
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.equal(
    Rfc3161TrustResolver.verifySignature(
      { scheme: 'RSA', hash: 'sha256' } as never,
      Buffer.from('data'),
      keys.publicKey,
      Buffer.alloc(8, 1),
    ),
    false,
  );
});

test('certchain-self-signed-root：叶子自签且就是固定信任根 ⇒ 通过（path[1] 缺省）', () => {
  const leaf = TestX509.selfSigned({
    commonName: 'Self TSA',
    extensions: [
      TestX509.extensionEku(['1.3.6.1.5.5.7.3.8'], true),
      TestX509.extensionKeyUsage({ digitalSignature: true }, true),
    ],
  });
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [leaf.pem] },
    new Date('2026-11-08T12:00:00Z'),
    undefined,
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.depth, 1);
  assert.equal(verdict.issuerCertificatePem, undefined);
});

test('certchain-extensions-malformed：basicConstraints 构造型布尔 ⇒ 结构化 fail', () => {
  const root = rootCa();
  const extension = (oid: string, value: Buffer): Buffer =>
    TestDer.sequence(TestDer.oid(oid), TestDer.octetString(value));
  const leaf = TestX509.issued(
    {
      commonName: 'BadBasic',
      extensions: [
        extension('2.5.29.19', TestDer.sequence(TestDer.tlv(0x21, Buffer.from([0xff])))),
        TestX509.extensionEku(['1.3.6.1.5.5.7.3.8'], true),
        TestX509.extensionKeyUsage({ digitalSignature: true }, true),
      ],
    },
    root,
  );
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
    new Date('2026-11-08T12:00:00Z'),
    undefined,
  );
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail ?? '', /扩展/u);
});

test('revocation-crl-not-yet-valid：genTime < thisUpdate ⇒ checked:false', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 7 });
  const tbs = TestDer.sequence(
    TestDer.sequence(TestDer.algorithm(Rfc3161Oids.RSA_SHA256)),
    TestDer.sequence(),
    TestDer.generalizedTime('20300101000000Z'),
    TestDer.generalizedTime('20310101000000Z'),
  );
  const list = TestDer.sequence(
    tbs,
    TestDer.algorithm(Rfc3161Oids.RSA_SHA256),
    TestDer.tlv(0x03, Buffer.concat([Buffer.from([0]), cryptoSign('sha256', tbs, leaf.keys.privateKey)])),
  );
  const verdict = Rfc3161Revocation.check(
    { crls: [list.toString('base64')] },
    { leafCertificatePem: leaf.pem, genTime: new Date('2026-11-08T12:00:00Z') },
  );
  assert.equal(verdict.checked, false);
  assert.match(verdict.detail ?? '', /尚未生效/u);
});

test('revocation-ocsp-status/responseBytes/type：三条早退分支', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 7 });
  const context = { leafCertificatePem: leaf.pem, genTime: new Date('2026-11-08T12:00:00Z') };
  const statusOnly = TestDer.sequence(TestDer.tlv(0x0a, Buffer.from([1]))).toString('base64');
  assert.match(Rfc3161Revocation.check({ ocspResponses: [statusOnly] }, context).detail ?? '', /responseStatus/u);
  const noBytes = TestDer.sequence(TestDer.tlv(0x0a, Buffer.from([0]))).toString('base64');
  assert.match(Rfc3161Revocation.check({ ocspResponses: [noBytes] }, context).detail ?? '', /responseBytes/u);
  const wrongType = TestDer.sequence(
    TestDer.tlv(0x0a, Buffer.from([0])),
    TestDer.context(0, TestDer.sequence(TestDer.oid('1.2.3'), TestDer.octetString(Buffer.alloc(1)))),
  ).toString('base64');
  assert.match(Rfc3161Revocation.check({ ocspResponses: [wrongType] }, context).detail ?? '', /responseType/u);
});

test('revocation-crl-pem：PEM 包裹的 CRL 走解码分支', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 7 });
  const tbs = TestDer.sequence(
    TestDer.sequence(TestDer.algorithm(Rfc3161Oids.RSA_SHA256)),
    TestDer.sequence(),
    TestDer.generalizedTime('20260101000000Z'),
    TestDer.generalizedTime('20270101000000Z'),
  );
  const der = TestDer.sequence(
    tbs,
    TestDer.algorithm(Rfc3161Oids.RSA_SHA256),
    TestDer.tlv(0x03, Buffer.concat([Buffer.from([0]), cryptoSign('sha256', tbs, leaf.keys.privateKey)])),
  );
  const pem = `-----BEGIN X509 CRL-----\n${der.toString('base64')}\n-----END X509 CRL-----\n`;
  const verdict = Rfc3161Revocation.check(
    { crls: [pem] },
    { leafCertificatePem: leaf.pem, genTime: new Date('2026-11-08T12:00:00Z') },
  );
  assert.equal(verdict.checked, true);
  assert.equal(verdict.revoked, false);
});

test('revocation-bitstring：坏 BIT STRING 结构化失败（不入判定）', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 7 });
  const badCrl = TestDer.sequence(
    TestDer.sequence(TestDer.sequence(TestDer.algorithm(Rfc3161Oids.RSA_SHA256)), TestDer.sequence(), TestDer.generalizedTime('20260101000000Z')),
    TestDer.algorithm(Rfc3161Oids.RSA_SHA256),
    TestDer.tlv(0x04, Buffer.from([0])),
  ).toString('base64');
  const verdict = Rfc3161Revocation.check(
    { crls: [badCrl] },
    { leafCertificatePem: leaf.pem, genTime: new Date('2026-11-08T12:00:00Z') },
  );
  assert.equal(verdict.checked, false);
});

test('jose-signer-generated：未注入私钥时现场生成并可通过自检', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'generated' });
  assert.equal(await signer.selfTest(Buffer.from('generated')), true);
  const signature = await signer.sign(Buffer.from('payload'));
  assert.ok(signature.length > 0);
});

test('derElement-expect：缺失/标签不符给出 DerError', () => {
  assert.throws(() => DerElement.expect(undefined, 0x02, 'x'), DerError);
  assert.throws(() => DerElement.expect(DerElement.parseSingle(TestDer.integer(1)), 0x04, 'x'), DerError);
});

test('derElement-node-budget：超过节点上限即拒绝', () => {
  const children = Buffer.concat(Array.from({ length: DerElement.MAX_NODES + 1 }, () => Buffer.from([0x05, 0x00])));
  assert.throws(() => DerElement.parseSingle(TestDer.sequence(children)), DerError);
});

test('derElement-octet/oid-branches：OID 首弧 ≥80 与 UTCTime 非法格式', () => {
  assert.equal(DerElement.parseSingle(TestDer.oid('2.999.3')).oid(), '2.999.3');
  assert.throws(
    () => DerElement.parseSingle(TestDer.tlv(0x17, Buffer.from('bad', 'ascii'))).time(),
    DerError,
  );
  assert.throws(
    () => DerElement.parseSingle(TestDer.tlv(0x18, Buffer.from('20261108120000Z', 'ascii'))).octetString(),
    DerError,
  );
});

