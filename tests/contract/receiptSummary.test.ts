/**
 * 契约测试：回执链尾条可信摘要的**签发侧**（M10）。
 *
 * 背景：`verifyAuditPack` 第三参能检出尾篡改/尾截断，但签发侧此前不产出摘要。
 * 本文件钉死 `ReceiptChain.signSummary()`：
 *  - 用与回执同一 signer 对 `JCS(summary)` 签名；
 *  - 收证方凭信任根验签并比对条数/尾哈希；
 *  - 改尾条/删尾条 ⇒ EXPECTED_MISMATCH；改摘要内容 ⇒ SIGNATURE_INVALID；
 *  - 未注入 signer ⇒ fail-closed 拒绝签发。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AuditPacks, JoseReceiptSigner, ReceiptChain } from '../../src/index.ts';
import { type AuditPack } from '../../src/receipts.ts';

test('m10-signed-summary：签名摘要令尾篡改/尾截断可检出', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'kid-summary' });
  const trustStore = { 'kid-summary': signer.publicSpki() };
  const chain = new ReceiptChain({
    issuerId: 'issuer-summary',
    signer,
    now: () => '2026-11-06T00:00:00.000Z',
  });
  for (let index = 0; index < 3; index += 1) {
    await chain.append({
      sessionId: 's',
      action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
    });
  }
  const receipts = chain.export();
  const pack: AuditPack = {
    issuerId: 'issuer-summary',
    exportedAt: '2026-11-06T00:00:00.000Z',
    receipts,
  };
  const signed = await chain.signSummary();
  assert.equal(signed.summary.receiptCount, 3);
  assert.equal(signed.summary.tailHash, ReceiptChain.hashOf(receipts.at(-1)!.payload));

  const ok = AuditPacks.verify(pack, trustStore, signed);
  assert.equal(ok.ok, true, `未改动时应通过：${JSON.stringify(ok.problems)}`);
  assert.equal(ok.commitmentChecked, true, '带外承诺的签名必须被真正验证');
  assert.ok(!ok.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));

  // 尾条被改：链自洽（没有后继），但签名摘要必须检出。
  const tamperedTail: AuditPack = {
    ...pack,
    receipts: receipts.map((receipt, index) =>
      index === receipts.length - 1
        ? { ...receipt, payload: { ...receipt.payload, sessionId: 'evil' } }
        : receipt,
    ),
  };
  const tailVerdict = AuditPacks.verify(tamperedTail, trustStore, signed);
  assert.equal(tailVerdict.ok, false);
  assert.ok(tailVerdict.problems.some((problem) => problem.code === 'EXPECTED_MISMATCH'));

  // 删尾条：条数与尾哈希同时不符。
  const truncated = AuditPacks.verify(
    { ...pack, receipts: receipts.slice(0, -1) },
    trustStore,
    signed,
  );
  assert.equal(truncated.ok, false);
  assert.ok(truncated.problems.some((problem) => problem.code === 'EXPECTED_MISMATCH'));

  // 改摘要内容（条数 3 → 4）：摘要签名必须验败。
  const forged = {
    summary: { ...signed.summary, receiptCount: 4 },
    signature: signed.signature,
  };
  const forgedVerdict = AuditPacks.verify(pack, trustStore, forged);
  assert.equal(forgedVerdict.ok, false);
  assert.equal(forgedVerdict.commitmentChecked, false, '验败的承诺不得标为已检查通过');
  assert.ok(forgedVerdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));

  // 没给带外承诺：commitmentChecked 恒 false（不许把「没带承诺」读成「已核对」）。
  assert.equal(AuditPacks.verify(pack, trustStore).commitmentChecked, false);

  // 无信任根：签名只能如实标「未查」，不能当作通过。
  const unproven = AuditPacks.verify(pack, undefined, signed);
  assert.equal(unproven.commitmentChecked, false);
  assert.ok(unproven.problems.some((problem) => problem.code === 'UNPROVEN_ORIGIN'));
});

test('m10-signed-summary-nosigner：未注入 signer 时拒绝签发', async () => {
  const chain = new ReceiptChain({ issuerId: 'no-signer' });
  await assert.rejects(() => chain.signSummary(), /需要注入 signer/);
  assert.deepEqual(chain.summary(), {
    issuerId: 'no-signer',
    receiptCount: 0,
    tailHash: '0'.repeat(64),
  });
});

test('CR2 M3：摘要签名算法标签非 EdDSA 不得被验过', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'kid-alg' });
  const trustStore = { 'kid-alg': signer.publicSpki() };
  const chain = new ReceiptChain({ issuerId: 'issuer-alg', signer });
  await chain.append({
    sessionId: 's',
    action: { kind: 'checkpoint', label: 'cp', eventCount: 1 },
  });
  const pack: AuditPack = {
    issuerId: 'issuer-alg',
    exportedAt: '2026-11-06T00:00:00.000Z',
    receipts: chain.export(),
  };
  const signed = await chain.signSummary();
  const forged = { summary: signed.summary, signature: { ...signed.signature, alg: 'ES256' as const } };
  const verdict = AuditPacks.verify(pack, trustStore, forged);
  assert.ok(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});
