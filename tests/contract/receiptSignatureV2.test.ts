/**
 * 回执签名 v2：信封头（alg/kid）纳入签名，并保留 v1 读取兼容（2026-12-05 CR P1）。
 *
 * v1 只签 JCS(payload)：改 kid/alg 不破坏签名，复核只能从**未受保护**的信封读标签。
 * v2 签 JCS({v,alg,kid,payload})；`version===2` 时禁止回退 v1（剥版本字段即降级攻击）。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

test('签发快照固定签发方与入队动作，签名、锚定和后继前哈希对应同一份规范载荷', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'issuer-key' });
  const signed: string[] = [];
  const anchored: string[] = [];
  const options = {
    issuerId: 'issuer',
    signer: { alg: signer.alg, kid: signer.kid, sign: async (bytes: Uint8Array) => {
      signed.push(Buffer.from(bytes).toString('utf8'));
      return signer.sign(bytes);
    } },
    anchor: { anchor: async (hash: string) => { anchored.push(hash); return []; } },
  };
  const chain = new ReceiptChain(options);
  const action = actionOf('原始输入');
  const pending = chain.append({ sessionId: 's', action });
  options.issuerId = 'other';
  action.argsDigest = '已更改';
  const first = await pending;
  assert.equal(first.payload.issuerId, 'issuer');
  assert.deepEqual(first.payload.action, actionOf('原始输入'));
  const digest = createHash('sha256').update(Jcs.serialize(first.payload)).digest('hex');
  assert.equal(anchored[0], digest);
  assert.equal(signed[0], Jcs.serialize({ v: 2, alg: signer.alg, kid: signer.kid, payload: first.payload }));
  Object.assign(first.payload, { seq: 900 });
  Object.assign(chain.export()[0]!.payload, { issuerId: 'forged' });
  const second = await chain.append({ sessionId: 's', action: actionOf('b') });
  assert.equal(second.payload.seq, 2);
  assert.equal(second.payload.previousReceiptHash, digest);
  assert.equal(anchored[1], chain.tailHash());
  const verdict = AuditPacks.verify({ issuerId: 'issuer', exportedAt: 'x', receipts: chain.export() }, { [signer.kid]: signer.publicSpki() });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
});

test('签名或锚定拒绝时不占用序号，不改变链尾，也不阻塞下一条', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'failure' });
  const refusal = new Error('拒绝');
  const chain = new ReceiptChain({
    issuerId: 'issuer', signer,
    anchor: { anchor: async () => { throw refusal; } },
  });
  const request = { sessionId: 's', action: actionOf('a') };
  await assert.rejects(chain.append(request), error => error === refusal);
  assert.equal(chain.tailHash(), ReceiptChain.GENESIS);
  assert.equal(chain.length(), 0);
  let calls = 0;
  const recovering = new ReceiptChain({ issuerId: 'issuer', signer: {
    kid: signer.kid, alg: signer.alg, sign: async bytes => {
      if (++calls === 1) throw refusal;
      return signer.sign(bytes);
    },
  } });
  const rejected = recovering.append(request);
  const next = recovering.append(request);
  await assert.rejects(rejected, error => error === refusal);
  assert.equal((await next).payload.seq, 1);
  assert.equal(recovering.length(), 1);
});
