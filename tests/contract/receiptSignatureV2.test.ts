/**
 * 回执签名 v2：信封头（alg/kid）纳入签名，并保留 v1 读取兼容（2026-12-05 CR P1）。
 *
 * v1 只签 JCS(payload)：改 kid/alg 不破坏签名，复核只能从**未受保护**的信封读标签。
 * v2 签 JCS({v,alg,kid,payload})；`version===2` 时禁止回退 v1（剥版本字段即降级攻击）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AuditPacks, JoseReceiptSigner, ReceiptChain } from '../../src/index.ts';
import type { ActionReceipt, AuditPack } from '../../src/index.ts';
import { Jcs } from '../../src/receipts.ts';

const actionOf = (label: string) => ({
  kind: 'tool_call' as const,
  toolName: 'probe',
  argsDigest: label,
  ok: true,
});

const signedPack = async (): Promise<{ pack: AuditPack; signer: JoseReceiptSigner }> => {
  const signer = await JoseReceiptSigner.create({ kid: 'kid-v2' });
  const chain = new ReceiptChain({ issuerId: 'issuer-v2', signer });
  await chain.append({ sessionId: 's', action: actionOf('a') });
  return { pack: { issuerId: 'issuer-v2', exportedAt: 'x', receipts: chain.export() }, signer };
};

test('v2：新签发回执带 version:2，且原样复核通过', async () => {
  const { pack, signer } = await signedPack();
  assert.equal(pack.receipts[0]?.signature?.version, 2);
  const verdict = AuditPacks.verify(pack, { 'kid-v2': signer.publicSpki() });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.signatureChecked, true);
});

test('v2：kid 改成另一把信任根里的密钥 ⇒ SIGNATURE_INVALID（头被签名钉住）', async () => {
  const { pack, signer } = await signedPack();
  const other = await JoseReceiptSigner.create({ kid: 'kid-other' });
  const tampered: AuditPack = {
    ...pack,
    receipts: pack.receipts.map((receipt) => ({
      ...receipt,
      signature: receipt.signature === null ? null : { ...receipt.signature, kid: 'kid-other' },
    })),
  };
  const verdict = AuditPacks.verify(tampered, {
    'kid-v2': signer.publicSpki(),
    'kid-other': other.publicSpki(),
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('v2：剥掉 version 字段不能降级成 v1 验签（仍判无效）', async () => {
  const { pack, signer } = await signedPack();
  const stripped: AuditPack = {
    ...pack,
    receipts: pack.receipts.map((receipt) => {
      if (receipt.signature === null) return receipt;
      // 显式只保留 v1 三字段（剥掉 version）。
      return {
        ...receipt,
        signature: {
          alg: receipt.signature.alg,
          kid: receipt.signature.kid,
          value: receipt.signature.value,
        },
      };
    }),
  };
  const verdict = AuditPacks.verify(stripped, { 'kid-v2': signer.publicSpki() });
  assert.equal(verdict.ok, false, 'v2 签名剥掉 version 后按 v1 口径验不过');
  assert.ok(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('v1 兼容：历史「只签 payload」的回执仍可复核', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'kid-v1' });
  const payload = {
    receiptId: 'legacy-1',
    issuerId: 'issuer-legacy',
    sessionId: 's',
    seq: 1,
    timestamp: '2026-12-06T00:00:00.000Z',
    previousReceiptHash: '0'.repeat(64),
    action: actionOf('legacy'),
  };
  const value = Buffer.from(
    await signer.sign(Buffer.from(Jcs.serialize(payload), 'utf8')),
  ).toString('base64url');
  const receipt: ActionReceipt = {
    payload: payload as never,
    signature: { alg: 'EdDSA', kid: 'kid-v1', value },
    anchors: [],
  };
  const verdict = AuditPacks.verify(
    { issuerId: 'issuer-legacy', exportedAt: 'x', receipts: [receipt] },
    { 'kid-v1': signer.publicSpki() },
  );
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.signatureChecked, true);
});
