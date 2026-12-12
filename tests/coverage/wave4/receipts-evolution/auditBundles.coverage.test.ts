/**
 * 覆盖补测：`src/kernel/receipts/auditBundle/auditBundles.ts`（审计包构建/复核）。
 *
 * 既有判据覆盖了主干（往返、签名、承诺、图、空包），缺的是**每条 fail-closed 分支的入口**：
 *  - `build` 在「run 带回执链但证书没绑定链尾」时抛错；
 *  - 形状守卫（MALFORMED_BUNDLE）与会话事件串台（SESSION_MISMATCH）；
 *  - 带外承诺的三种声明（回执条数 / 尾哈希 / 会话事件数）各自的不符分支；
 *  - 回执绑定缺失/不一致、全局链前缀越界/空链/错位。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AuditBundles } from '../../../../src/kernel/receipts/auditBundle/auditBundles.ts';
import { ExecutionCertificates } from '../../../../src/kernel/receipts/executionCertificate/executionCertificates.ts';
import { ReceiptChain } from '../../../../src/kernel/receipts/receiptChain.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';
import type { AuditBundle, AuditBundleSession } from '../../../../src/contracts/ports/receipts/auditBundle.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

const EXPORTED_AT = '2026-12-06T00:00:00.000Z';

/** 造一条同会话事件。 */
const eventOf = (sessionId: string, seq: number): SessionEvent => ({
  id: `${sessionId}-e${String(seq)}`,
  type: 'system',
  sessionId,
  timestamp: EXPORTED_AT,
  seq,
  payload: { content: `${sessionId}-${String(seq)}` },
});

/** 造一条回执链（固定时钟、无签名器）。 */
const receiptsOf = async (count: number, issuerId: string): Promise<readonly ActionReceipt[]> => {
  const chain = new ReceiptChain({ issuerId, now: () => EXPORTED_AT });
  for (let index = 0; index < count; index += 1) {
    await chain.append({
      sessionId: 's',
      action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
    });
  }
  return chain.export();
};

/** 单会话审计包（证书可选：给了回执就按链尾绑定）。 */
const bundleOf = async (
  sessionId: string,
  eventCount: number,
  receiptCount: number,
): Promise<{ readonly bundle: AuditBundle; readonly receipts: readonly ActionReceipt[] }> => {
  const events = Array.from({ length: eventCount }, (_unused, index) => eventOf(sessionId, index + 1));
  const receipts = await receiptsOf(receiptCount, 'issuer-main');
  const last = receipts.at(-1)!;
  const bundle = AuditBundles.build({
    runs: [
      {
        events,
        ...(receiptCount === 0
          ? {}
          : {
              receipts,
              certificate: ExecutionCertificates.build({
                events,
                sessionId,
                receipt: {
                  issuerId: last.payload.issuerId,
                  receiptCount: receipts.length,
                  tailHash: ReceiptChain.hashOf(last.payload),
                },
                issuedAt: EXPORTED_AT,
              }),
            }),
      },
    ],
    exportedAt: EXPORTED_AT,
    ...(receiptCount === 0 ? {} : { receipts }),
  });
  return { bundle, receipts };
};

test('build：带回执链但显式证书没绑定链尾 ⇒ 抛错（不产出「看起来绑定了」的包）', async () => {
  const events = [eventOf('s', 1)];
  const receipts = await receiptsOf(1, 'issuer-main');
  const unbound = ExecutionCertificates.build({ events, sessionId: 's', issuedAt: EXPORTED_AT });
  assert.equal(unbound.receipt, undefined);
  assert.throws(
    () => AuditBundles.build({ runs: [{ events, receipts, certificate: unbound }], exportedAt: EXPORTED_AT }),
    /回执链|绑定链尾/u,
    '证书未绑定链尾时不得静默构建',
  );
});

test('build：显式证书已绑定链尾 / 无回执链时正常构建，可选字段按存在性展开', async () => {
  const events = [eventOf('s', 1)];
  const receipts = await receiptsOf(2, 'issuer-main');
  const last = receipts.at(-1)!;
  const bound = ExecutionCertificates.build({
    events,
    sessionId: 's',
    receipt: {
      issuerId: last.payload.issuerId,
      receiptCount: receipts.length,
      tailHash: ReceiptChain.hashOf(last.payload),
    },
    issuedAt: EXPORTED_AT,
  });
  const bundle = AuditBundles.build({
    runs: [{ events, receipts, certificate: bound }],
    exportedAt: EXPORTED_AT,
    graph: { nodes: [], edges: [], version: 1 } as never,
    reliability: { score: 1 } as never,
  });
  assert.equal('graph' in bundle, true, '显式 graph 必须进包');
  assert.equal('reliability' in bundle, true, '显式 reliability 必须进包');
  assert.deepEqual(
    bundle.sessions[0]?.receipts,
    receipts,
    '会话带回执链时必须保留（否则会话内链无从复核）',
  );

  const noReceipts = AuditBundles.build({ runs: [{ events }], exportedAt: EXPORTED_AT });
  assert.equal('receipts' in noReceipts.sessions[0]!, false, '无回执链时不得写入空数组');
  assert.equal(AuditBundles.verify(noReceipts).ok, true);
});

test('verify：形状非法 ⇒ MALFORMED_BUNDLE（空真值不得通过）', () => {
  const verdict = AuditBundles.verify({ version: 2, exportedAt: EXPORTED_AT, sessions: [] } as never);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.signatureChecked, false);
  assert.equal(verdict.commitmentChecked, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'MALFORMED_BUNDLE'));

  const notBundle = AuditBundles.verify([] as never);
  assert.equal(notBundle.ok, false);
  assert.ok(notBundle.problems.some((problem) => problem.code === 'MALFORMED_BUNDLE'));
});

test('verify：带外承诺只给尾哈希 / 只给会话事件数 都算「核对过」', async () => {
  const { bundle, receipts } = await bundleOf('s', 2, 2);
  const tailHash = ReceiptChain.hashOf(receipts.at(-1)!.payload);

  const tailOnly = AuditBundles.verify(bundle, { expected: { tailHash } });
  assert.equal(tailOnly.commitmentChecked, true);
  assert.equal(tailOnly.ok, true, JSON.stringify(tailOnly.problems));

  const countsOnly = AuditBundles.verify(bundle, { expected: { sessionEventCounts: { s: 2 } } });
  assert.equal(countsOnly.commitmentChecked, true);
  assert.equal(countsOnly.ok, true, JSON.stringify(countsOnly.problems));
});

test('verify：空回执链 + 承诺 0 条/创世尾哈希 ⇒ 用 GENESIS 比对且通过', async () => {
  const events = [eventOf('s', 1)];
  const bundle = AuditBundles.build({ runs: [{ events }], exportedAt: EXPORTED_AT });
  const verdict = AuditBundles.verify(bundle, {
    expected: { receiptCount: 0, tailHash: ReceiptChain.GENESIS, sessionEventCounts: { s: 1 } },
  });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.commitmentChecked, true);
});

test('verify：会话集合与承诺不符（多承诺 / 承诺了不存在的会话 / 事件数不符）', async () => {
  const { bundle } = await bundleOf('s', 2, 2);

  const extraCommitted = AuditBundles.verify(bundle, {
    expected: { sessionEventCounts: { s: 2, ghost: 1 } },
  });
  assert.equal(extraCommitted.ok, false);
  assert.ok(
    extraCommitted.problems.some(
      (problem) => problem.code === 'COMMITMENT_MISMATCH' && problem.detail.includes('会话集合'),
    ),
    JSON.stringify(extraCommitted.problems),
  );

  const ghostSession = AuditBundles.verify(bundle, { expected: { sessionEventCounts: { ghost: 1 } } });
  assert.equal(ghostSession.ok, false);
  assert.ok(
    ghostSession.problems.some(
      (problem) => problem.code === 'COMMITMENT_MISMATCH' && problem.detail.includes('不在包内'),
    ),
    JSON.stringify(ghostSession.problems),
  );

  const wrongCount = AuditBundles.verify(bundle, { expected: { sessionEventCounts: { s: 99 } } });
  assert.equal(wrongCount.ok, false);
  assert.ok(
    wrongCount.problems.some(
      (problem) => problem.code === 'COMMITMENT_MISMATCH' && problem.detail.includes('事件条数'),
    ),
    JSON.stringify(wrongCount.problems),
  );
});

test('verify：会话事件流串台 ⇒ SESSION_MISMATCH', async () => {
  const { bundle } = await bundleOf('s', 1, 1);
  const session = bundle.sessions[0]!;
  const foreignEvents = [eventOf('other', 1)];
  const tampered: AuditBundle = {
    ...bundle,
    sessions: [{ ...session, events: foreignEvents } as AuditBundleSession],
  };
  const verdict = AuditBundles.verify(tampered);
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.problems.some((problem) => problem.code === 'SESSION_MISMATCH'),
    JSON.stringify(verdict.problems),
  );
});

test('verify：会话回执链与证书绑定缺失/不一致 ⇒ RECEIPT_BINDING_MISMATCH', async () => {
  const { bundle } = await bundleOf('s', 1, 2);
  const session = bundle.sessions[0]!;

  // 有回执但证书没有绑定（binding 存在、certificate.receipt 缺失）。
  const unboundCertificate = ExecutionCertificates.build({
    events: session.events,
    sessionId: 's',
    issuedAt: EXPORTED_AT,
  });
  const unbound: AuditBundle = {
    ...bundle,
    sessions: [{ ...session, certificate: unboundCertificate } as AuditBundleSession],
  };
  const unboundVerdict = AuditBundles.verify(unbound);
  assert.equal(unboundVerdict.ok, false);
  assert.ok(
    unboundVerdict.problems.some(
      (problem) => problem.code === 'RECEIPT_BINDING_MISMATCH' && problem.detail.includes('未绑定'),
    ),
    JSON.stringify(unboundVerdict.problems),
  );

  // 证书绑定的是另一条链尾 ⇒ 不一致。
  const otherChain = await receiptsOf(2, 'issuer-other');
  const otherLast = otherChain.at(-1)!;
  const wrongBinding = ExecutionCertificates.build({
    events: session.events,
    sessionId: 's',
    receipt: {
      issuerId: otherLast.payload.issuerId,
      receiptCount: otherChain.length,
      tailHash: ReceiptChain.hashOf(otherLast.payload),
    },
    issuedAt: EXPORTED_AT,
  });
  const mismatched: AuditBundle = {
    ...bundle,
    sessions: [{ ...session, certificate: wrongBinding } as AuditBundleSession],
  };
  const mismatchedVerdict = AuditBundles.verify(mismatched);
  assert.equal(mismatchedVerdict.ok, false);
  assert.ok(
    mismatchedVerdict.problems.some(
      (problem) => problem.code === 'RECEIPT_BINDING_MISMATCH' && problem.detail.includes('不一致'),
    ),
    JSON.stringify(mismatchedVerdict.problems),
  );

  // 空回执链 + 证书无绑定：binding 与 certificate.receipt 都缺 ⇒ 也走「未绑定」分支。
  const emptyReceipts: AuditBundle = {
    ...bundle,
    sessions: [{ ...session, receipts: [], certificate: unboundCertificate } as AuditBundleSession],
  };
  const emptyVerdict = AuditBundles.verify(emptyReceipts);
  assert.ok(
    emptyVerdict.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'),
    JSON.stringify(emptyVerdict.problems),
  );

  // 空回执链 + 证书**有**绑定：binding 缺失时 issuer 取证书的绑定（不是 'unknown'）。
  const emptyWithBound: AuditBundle = {
    ...bundle,
    sessions: [{ ...session, receipts: [] } as AuditBundleSession],
  };
  const emptyBoundVerdict = AuditBundles.verify(emptyWithBound);
  assert.ok(
    emptyBoundVerdict.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'),
    JSON.stringify(emptyBoundVerdict.problems),
  );
});

test('verify：证书绑定了回执链但包内无回执链 ⇒ RECEIPT_BINDING_MISMATCH（2026-12-12 CR4）', async () => {
  const { bundle } = await bundleOf('s', 1, 2);
  const session = bundle.sessions[0]!;
  // 剥掉会话回执与包级回执，只留证书里的链尾承诺。
  const sessionWithoutReceipts: Record<string, unknown> = { ...session };
  delete sessionWithoutReceipts['receipts'];
  const stripped: AuditBundle = {
    ...bundle,
    sessions: [sessionWithoutReceipts as unknown as AuditBundleSession],
  };
  delete (stripped as { receipts?: unknown }).receipts;
  const verdict = AuditBundles.verify(stripped);
  assert.equal(verdict.ok, false, '承诺没有可核对对象时不得判 ok');
  assert.ok(
    verdict.problems.some(
      (problem) => problem.code === 'RECEIPT_BINDING_MISMATCH' && problem.detail.includes('绑定不可核对'),
    ),
    JSON.stringify(verdict.problems),
  );
});

test('verify：证书链尾前缀在全局链中越界 / 空链 / 错位 ⇒ RECEIPT_BINDING_MISMATCH', async () => {
  const { bundle } = await bundleOf('s', 1, 2);
  const session = bundle.sessions[0]!;
  const last = bundle.receipts!.at(-1)!;

  const withBinding = (receiptCount: number, tailHash: string): AuditBundle => {
    const certificate = ExecutionCertificates.build({
      events: session.events,
      sessionId: 's',
      receipt: { issuerId: last.payload.issuerId, receiptCount, tailHash },
      issuedAt: EXPORTED_AT,
    });
    return { ...bundle, sessions: [{ ...session, certificate } as AuditBundleSession] };
  };

  const beyond = AuditBundles.verify(withBinding(99, ReceiptChain.hashOf(last.payload)));
  assert.equal(beyond.ok, false);
  assert.ok(
    beyond.problems.some(
      (problem) => problem.code === 'RECEIPT_BINDING_MISMATCH' && problem.detail.includes('超出全局链长度'),
    ),
    JSON.stringify(beyond.problems),
  );

  const emptyBound = AuditBundles.verify(withBinding(0, ReceiptChain.GENESIS));
  assert.equal(emptyBound.ok, false);
  assert.ok(
    emptyBound.problems.some(
      (problem) => problem.code === 'RECEIPT_BINDING_MISMATCH' && problem.detail.includes('绑定空链'),
    ),
    JSON.stringify(emptyBound.problems),
  );

  const misaligned = AuditBundles.verify(withBinding(2, 'f'.repeat(64)));
  assert.equal(misaligned.ok, false);
  assert.ok(
    misaligned.problems.some(
      (problem) => problem.code === 'RECEIPT_BINDING_MISMATCH' && problem.detail.includes('链尾前缀'),
    ),
    JSON.stringify(misaligned.problems),
  );
});
