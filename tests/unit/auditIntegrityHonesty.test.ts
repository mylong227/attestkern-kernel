/**
 * 审计交付物的诚实性判据（2026-11-08 审计 P1/P2）。
 *
 * 钉死三件「自洽 ≠ 完好」的事故：
 *  1. **空包真空合格**：`[].every(...)` 恒 true ⇒ `{receipts: []}` 曾判 `ok:true`；
 *     现在空包机读为 `EMPTY_PACK` / `EMPTY_BUNDLE` 的失败。
 *  2. **锚定 = base64 子串包含**：伪造 `token = base64(digest)` 即可判 `anchored`/`compliant`；
 *     现在由 `Rfc3161Verifier` 真实解析 TSTInfo.messageImprint —— 畸形令牌直接
 *     `ANCHOR_MALFORMED`，`anchored` 只认「imprint 匹配 + CMS 签名在 TSA 信任输入下验证通过」。
 *  3. **证书签名从未被检查 + 截断后可重算自洽**：带签名信封的证书必须真验签；无签名/无带外
 *     承诺时必须显式声明 `COMMITMENT_UNVERIFIED`，给出承诺时按承诺核对并检出截断。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { JoseReceiptSigner, ReceiptChain } from '../../src/index.ts';
import { AuditBundles, AuditPacks, ExecutionCertificates } from '../../src/receipts.ts';
import type { ActionReceipt } from '../../src/receipts.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AuditBundle, AuditBundleSession } from '../../src/contracts/ports/receipts/auditBundle.ts';

const eventOf = (sessionId: string, seq: number): SessionEvent => ({
  id: `${sessionId}-e${String(seq)}`,
  type: 'system',
  sessionId,
  timestamp: '2026-11-08T00:00:00.000Z',
  seq,
  payload: { content: `${sessionId}-${String(seq)}` },
});

const receiptsOf = async (
  count: number,
  issuerId: string,
): Promise<readonly ActionReceipt[]> => {
  const chain = new ReceiptChain({ issuerId, now: () => '2026-11-08T00:00:00.000Z' });
  for (let index = 0; index < count; index += 1) {
    await chain.append({
      sessionId: 's',
      action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
    });
  }
  return chain.export();
};

/** 单会话审计包（证书按给定回执重建，模拟「篡改后重算自洽」的攻击者）。 */
const bundleOf = (
  events: readonly SessionEvent[],
  receipts: readonly ActionReceipt[],
): AuditBundle => {
  const last = receipts.at(-1)!;
  const certificate = ExecutionCertificates.build({
    events,
    sessionId: 's',
    receipt: {
      issuerId: last.payload.issuerId,
      receiptCount: receipts.length,
      tailHash: ReceiptChain.hashOf(last.payload),
    },
    issuedAt: '2026-11-08T00:00:00.000Z',
  });
  return {
    version: 1,
    exportedAt: '2026-11-08T00:00:00.000Z',
    sessions: [{ sessionId: 's', events, certificate, receipts }],
    receipts,
  };
};

test('空审计包：ok:false + EMPTY_PACK（空真值不得被读成「完好」）', () => {
  const verdict = AuditPacks.verify({
    issuerId: 'issuer-empty',
    exportedAt: '2026-11-08T00:00:00.000Z',
    receipts: [],
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.compliant, false);
  assert.equal(verdict.signatureChecked, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'EMPTY_PACK'));
});

test('重贴 issuer 标签：合法链换包级 issuerId ⇒ ISSUER_MISMATCH（2026-11-11 审计 P2）', async () => {
  const receipts = await receiptsOf(2, 'issuer-real');
  const relabeled = AuditPacks.verify({
    issuerId: 'attacker-label',
    exportedAt: '2026-11-08T00:00:00.000Z',
    receipts,
  });
  assert.equal(relabeled.ok, false, '合法链重贴标签不得判结构完好');
  assert.ok(relabeled.problems.some((problem) => problem.code === 'ISSUER_MISMATCH'));
  // 对照：标签与载荷一致时无该问题码。
  const honest = AuditPacks.verify({
    issuerId: 'issuer-real',
    exportedAt: '2026-11-08T00:00:00.000Z',
    receipts,
  });
  assert.equal(honest.ok, true, JSON.stringify(honest.problems));
  assert.ok(!honest.problems.some((problem) => problem.code === 'ISSUER_MISMATCH'));
});

test('空审计包（bundle）：ok:false + EMPTY_BUNDLE', () => {
  const verdict = AuditBundles.verify({
    version: 1,
    exportedAt: '2026-11-08T00:00:00.000Z',
    sessions: [],
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'EMPTY_BUNDLE'));
  assert.equal(verdict.signatureChecked, false);
  assert.equal(verdict.commitmentChecked, false);
});

test('R4/p04-3：带外承诺（expected）畸形回 MALFORMED_PACK，不抛裸 TypeError', async () => {
  const receipts = await receiptsOf(1, 'issuer-expected');
  const pack = { issuerId: 'issuer-expected', exportedAt: '2026-11-08T00:00:00.000Z', receipts };
  const verifyRaw = (expected: unknown) =>
    AuditPacks.verify(
      pack,
      undefined,
      expected as unknown as Parameters<typeof AuditPacks.verify>[2],
    );

  // 旧实现直接 `'summary' in expected` / `expectation.tailHash.slice` ⇒ null / 缺字段即 TypeError。
  assert.ok(verifyRaw(null).problems.some((problem) => problem.code === 'MALFORMED_PACK'));
  assert.ok(verifyRaw({ receiptCount: 1 }).problems.some((problem) => problem.code === 'MALFORMED_PACK'));
  assert.ok(
    verifyRaw({ summary: { issuerId: 'x' }, signature: null }).problems.some(
      (problem) => problem.code === 'MALFORMED_PACK',
    ),
  );
  // 对照：合法承诺照常参与比对（畸形拒绝没有放宽正常路径）。
  const honest = AuditPacks.verify(pack, undefined, {
    receiptCount: 1,
    tailHash: ReceiptChain.hashOf(receipts[0]!.payload),
  });
  assert.equal(honest.ok, true, JSON.stringify(honest.problems));
});

test('伪造锚定：token=base64(digest) 不可解析为 TimeStampResp ⇒ 不得判 anchored/compliant', async () => {
  const receipts = await receiptsOf(1, 'issuer-anchor');
  const first = receipts[0]!;
  const digest = ReceiptChain.hashOf(first.payload);
  const forgedToken = Buffer.from(digest, 'hex').toString('base64');
  const verdict = AuditPacks.verify({
    issuerId: 'issuer-anchor',
    exportedAt: '2026-11-08T00:00:00.000Z',
    receipts: [
      {
        ...first,
        anchors: [{ kind: 'rfc3161', anchoredAt: '2026-11-08T00:00:00.000Z', token: forgedToken }],
      },
    ],
  });
  // 结构层仍通过（令牌形态合法、链自洽），但绝不能声称外部锚定已证明。
  assert.equal(verdict.ok, true);
  const one = verdict.verdicts[0]!;
  // 真实验签器：没有可解析的 messageImprint ⇒ containment=false（旧实现会误报 true）。
  assert.equal(one.anchorTokenContainsDigest, false, '畸形令牌没有 imprint，不能报形态匹配');
  assert.equal(one.anchorVerified, false);
  assert.equal(one.anchorStatus, 'malformed');
  assert.equal(one.anchored, false, '没有可验证的 TSA 签名时不得声称已锚定');
  assert.ok(one.unproven.some((reason) => reason.includes('anchor')));
  assert.equal(verdict.compliant, false, '仅令牌包含哈希绝不判合规');
  assert.ok(
    verdict.problems.some((problem) => problem.code === 'ANCHOR_MALFORMED'),
    `必须给出显式原因：${JSON.stringify(verdict.problems)}`,
  );

  // 反例：连 DER 都不是的垃圾令牌 ⇒ ANCHOR_MALFORMED（旧实现误报 ANCHOR_MISMATCH）。
  const mismatched = AuditPacks.verify({
    issuerId: 'issuer-anchor',
    exportedAt: '2026-11-08T00:00:00.000Z',
    receipts: [
      {
        ...first,
        anchors: [
          {
            kind: 'rfc3161',
            anchoredAt: '2026-11-08T00:00:00.000Z',
            token: Buffer.from('not-this-receipt').toString('base64'),
          },
        ],
      },
    ],
  });
  assert.equal(mismatched.verdicts[0]?.anchorTokenContainsDigest, false);
  assert.equal(mismatched.verdicts[0]?.anchored, false);
  assert.equal(mismatched.compliant, false);
  assert.ok(mismatched.problems.some((problem) => problem.code === 'ANCHOR_MALFORMED'));
});

test('截断后重算证书的未签名 bundle：不得声称完好，并显式声明承诺未验证', async () => {
  const events = [eventOf('s', 1), eventOf('s', 2), eventOf('s', 3)];
  const receipts = await receiptsOf(3, 'issuer-truncate');
  const original = bundleOf(events, receipts);
  const clean = AuditBundles.verify(original);
  assert.equal(clean.ok, true, JSON.stringify(clean.problems));
  assert.equal(clean.signatureChecked, false, '无签名材料时不得声称已验签');
  assert.equal(clean.commitmentChecked, false);
  assert.ok(clean.problems.some((problem) => problem.code === 'COMMITMENT_UNVERIFIED'));

  // 攻击者：删掉尾条回执与最后一条事件，再**重算**证书绑定 ⇒ 包内完全自洽。
  const truncatedReceipts = receipts.slice(0, 2);
  const truncatedEvents = events.slice(0, 2);
  const forged = bundleOf(truncatedEvents, truncatedReceipts);
  const verdict = AuditBundles.verify(forged);
  // 结构/链仍然自洽 ⇒ ok:true——这正是危险点：必须靠 signatureChecked/commitment 区分
  // 「结构自洽」与「完好未被篡改」，绝不能一边 ok:true 一边暗示签名已验。
  assert.equal(verdict.ok, true);
  assert.equal(verdict.signatureChecked, false, '无签名材料时不得声称已验签');
  assert.ok(
    verdict.problems.some((problem) => problem.code === 'COMMITMENT_UNVERIFIED'),
    '结构自洽 ≠ 完好：必须显式声明承诺未验证',
  );

  // 带外承诺（来自复核方信任的通道）⇒ 截断被检出，ok:false。
  const expected = {
    receiptCount: 3,
    tailHash: ReceiptChain.hashOf(receipts.at(-1)!.payload),
    sessionEventCounts: { s: 3 },
  };
  const committed = AuditBundles.verify(forged, { expected });
  assert.equal(committed.commitmentChecked, true);
  assert.equal(committed.ok, false);
  assert.ok(
    committed.problems.some((problem) => problem.code === 'COMMITMENT_MISMATCH'),
    `带外承诺必须检出截断：${JSON.stringify(committed.problems)}`,
  );

  // 未改动的包在承诺核对下仍通过。
  const intact = AuditBundles.verify(original, { expected });
  assert.equal(intact.ok, true, JSON.stringify(intact.problems));
  assert.equal(intact.commitmentChecked, true);
});

test('带签名信封的证书：真正验签并如实标注 signatureChecked', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'cert-kid' });
  const trustStore = { 'cert-kid': signer.publicSpki() };
  const events = [eventOf('s', 1)];
  const receipts = await receiptsOf(1, 'issuer-cert');
  const bare = bundleOf(events, receipts);
  const session = bare.sessions[0]!;
  const signedCertificate = await ExecutionCertificates.sign(session.certificate, signer);
  const signedSession = { ...session, certificate: signedCertificate } as unknown as AuditBundleSession;
  const signedBundle: AuditBundle = { ...bare, sessions: [signedSession] };

  const trusted = AuditBundles.verify(signedBundle, { trustStore });
  assert.equal(trusted.ok, true, JSON.stringify(trusted.problems));
  assert.equal(trusted.signatureChecked, true, '证书签名必须被真正检查并如实标注');

  // 声称签名但信任根没有该 kid ⇒ 来源未证明，整包不 ok。
  const unproven = AuditBundles.verify(signedBundle, { trustStore: {} });
  assert.equal(unproven.signatureChecked, false);
  assert.equal(unproven.ok, false);
  assert.ok(unproven.problems.some((problem) => problem.code === 'UNPROVEN_ORIGIN'));

  // 改证书字段（事件条数）⇒ 签名失配。
  const tamperedSession = {
    ...session,
    certificate: {
      ...signedCertificate,
      certificate: { ...signedCertificate.certificate, eventCount: 99 },
    },
  } as unknown as AuditBundleSession;
  const tampered = AuditBundles.verify(
    { ...bare, sessions: [tamperedSession] },
    { trustStore },
  );
  assert.equal(tampered.ok, false);
  assert.ok(tampered.problems.some((problem) => problem.code === 'CERTIFICATE_INVALID'));
});

test('整包签名 + 信任根：signatureChecked:true 且不再要求带外承诺', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'bundle-kid' });
  const trustStore = { 'bundle-kid': signer.publicSpki() };
  const events = [eventOf('s', 1)];
  const receipts = await receiptsOf(1, 'issuer-bundle-sign');
  const signed = await AuditBundles.sign(bundleOf(events, receipts), signer);
  const verdict = AuditBundles.verify(signed, { trustStore });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.signatureChecked, true);
  assert.equal(verdict.commitmentChecked, false);
  assert.ok(!verdict.problems.some((problem) => problem.code === 'COMMITMENT_UNVERIFIED'));
});
