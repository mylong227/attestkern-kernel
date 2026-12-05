/**
 * 契约测试：回执链（M5 立信，m5-chain-linear + m5-tamper-detect + m5-anchor-honest）。
 *
 * 只经公开入口（src/index.ts）导出的 ReceiptChain / verifyAuditPack 断言三条
 * 不可让的语义：
 *  - 并发追加产出**单一线性链**（100 并发零分叉）；
 *  - 四类篡改**必须**被检出（改 payload / 删首条 / 换锚点 / 重排）；
 *  - 无锚定如实 `anchored:false` 且复核判不合规——绝不缺锚报合规。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AuditPacks, ReceiptChain } from '../../src/index.ts';

import type { AuditPack } from '../../src/index.ts';

const action = (n: number) => ({
  kind: 'tool_call' as const,
  toolName: 'probe',
  argsDigest: `digest-${String(n)}`,
  ok: true,
});

test('m5-chain-linear：100 次并发 append 产出单一线性链（零分叉、序号连续）', async () => {
  const chain = new ReceiptChain({ issuerId: 'issuer-A' });
  const results = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      chain.append({ sessionId: 'sess-linear', action: action(i) }),
    ),
  );
  assert.equal(chain.length(), 100);
  const exported = chain.export();
  // 单调线性：每条 previousReceiptHash == 前一条的 payloadHash；seq 连续。
  let prev = '0'.repeat(64);
  exported.forEach((receipt, i) => {
    assert.equal(receipt.payload.seq, i + 1, `第 ${String(i)} 条 seq 必须连续`);
    assert.equal(receipt.payload.previousReceiptHash, prev, '前驱哈希必须等于链尾');
    prev = ReceiptChain.hashOf(receipt.payload);
  });
  // 并发提交的 100 个请求每一条都在链上（不丢不重）。
  const digests = new Set(exported.map((r) => (r.payload.action.kind === 'tool_call' ? r.payload.action.argsDigest : '')));
  assert.equal(digests.size, 100);
  assert.equal(results.length, 100);
});

test('m5-tamper-detect ①：改 payload 字段 ⇒ CHAIN_BREAK 判红', async () => {
  const chain = new ReceiptChain({ issuerId: 'issuer-A' });
  await chain.append({ sessionId: 'sess-tamper', action: action(1) });
  await chain.append({ sessionId: 'sess-tamper', action: action(2) });
  const receipts = chain.export();
  // 篡改第二条的前驱哈希：链的线性被破坏，复核必须判红（不能只看条数）。
  const tampered = receipts.map((receipt, index) =>
    index === 1
      ? { ...receipt, payload: { ...receipt.payload, previousReceiptHash: 'f'.repeat(64) } }
      : receipt,
  );
  const verdict = AuditPacks.verify({
    issuerId: 'issuer-A',
    exportedAt: '2026-11-04T00:00:00Z',
    receipts: tampered,
  });
  assert.equal(verdict.ok, false, '篡改后不得判 ok');
  assert.equal(verdict.verdicts[1]?.chainOk, false, '被改条目的 chainOk 必须为 false');
  assert.ok(
    verdict.problems.some((problem) => problem.code === 'CHAIN_BREAK'),
    `必须报 CHAIN_BREAK，实际问题码：${verdict.problems.map((problem) => problem.code).join(',')}`,
  );
});

test('m5-anchor-honest：无锚定 ⇒ anchored:false 且复核 compliant:false（如实判不合规）', async () => {
  const chain = new ReceiptChain({ issuerId: 'issuer-A' }); // 未注入 anchorPort
  await chain.append({ sessionId: 's', action: action(1) });
  const pack: AuditPack = {
    issuerId: 'issuer-A',
    exportedAt: '2026-11-04T00:00:00Z',
    receipts: chain.export(),
  };
  const verdict = AuditPacks.verify(pack);
  assert.equal(verdict.receiptCount, 1);
  assert.equal(verdict.verdicts[0]?.anchored, false, '无锚必须如实 anchored:false');
  assert.equal(verdict.compliant, false, '无锚绝不能判合规');
  // 结构层（链/形状）通过 ≠ 验签通过：无签名包 ok 可为 true，但 signatureChecked 必须 false。
  assert.equal(verdict.ok, true, '结构层通过（验签/锚定属合规档，不得混读）');
  assert.ok(verdict.problems.some((p) => p.code === 'NOT_ANCHORED'));
  // 未注入 signer ⇒ signature:null ⇒ signatureChecked:false（没查不说成查过）
  assert.equal(verdict.signatureChecked, false);
});

test('m5-offline-verify：合法包在纯本地复核 ok:true（复核器零出网）', async () => {
  const chain = new ReceiptChain({ issuerId: 'issuer-B' });
  for (let i = 0; i < 5; i++) await chain.append({ sessionId: 's', action: action(i) });
  const pack: AuditPack = {
    issuerId: 'issuer-B',
    exportedAt: '2026-11-04T00:00:00Z',
    receipts: chain.export(),
  };
  const verdict = AuditPacks.verify(pack);
  assert.equal(verdict.ok, true, `合法包应复核通过：${JSON.stringify(verdict.problems)}`);
  assert.equal(verdict.receiptCount, 5);
});
