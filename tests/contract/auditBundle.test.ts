/**
 * 契约测试：审计包（单文件离线复核，M16）。
 *
 * 锁：事件证书 / 回执链尾 / 执行图 / 整包签名四层在一次复核里全部生效；
 * 任一层被篡改都返回对应问题码。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { JoseReceiptSigner, ReceiptChain, type SessionEvent } from '../../src/index.ts';
import {
  AuditBundles,
  ExecutionCertificates,
  ExecutionGraphs,
  EventMerkle,
} from '../../src/receipts.ts';

const eventOf = (sessionId: string, seq: number, payload: Record<string, unknown> = {}): SessionEvent => {
  return {
    id: `${sessionId}-e${String(seq)}`,
    type: 'system',
    sessionId,
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload: { content: `${sessionId}-${String(seq)}`, ...payload },
  };
}

const chainFor = async (sessionId: string, count: number, signer: JoseReceiptSigner) => {
  const chain = new ReceiptChain({ issuerId: `${sessionId}-issuer`, signer });
  for (let index = 0; index < count; index += 1) {
    await chain.append({
      sessionId,
      action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
    });
  }
  return chain;
}

/** 用全局链前缀构造证书（测试辅助）。 */
const buildCertificateFor = (
  events: readonly SessionEvent[],
  receipts: readonly import('../../src/receipts.ts').ActionReceipt[],
) => {
  const last = receipts.at(-1)!;
  return ExecutionCertificates.build({
    events,
    receipt: {
      issuerId: last.payload.issuerId,
      receiptCount: receipts.length,
      tailHash: ReceiptChain.hashOf(last.payload),
    },
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
}

test('m16-bundle-roundtrip：事件 + 回执 + 图 + 签名一次复核通过', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'bundle-kid' });
  const trustStore = { 'bundle-kid': signer.publicSpki() };
  const rootEvents = [eventOf('root', 1), eventOf('root', 2, { childSessionId: 'child' })];
  const childEvents = [eventOf('child', 1), eventOf('child', 2)];
  const rootChain = await chainFor('root', 2, signer);
  const childChain = await chainFor('child', 2, signer);
  const graph = ExecutionGraphs.build({
    runs: [{ events: rootEvents }, { events: childEvents }],
    edges: [
      {
        parentSessionId: 'root',
        childSessionId: 'child',
        delegationEventHash: EventMerkle.leafHash(rootEvents[1]!),
      },
    ],
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  const bundle = AuditBundles.build({
    runs: [
      { events: rootEvents, receipts: rootChain.export() },
      { events: childEvents, receipts: childChain.export() },
    ],
    graph,
    exportedAt: '2026-11-06T00:00:00.000Z',
  });
  const signed = await AuditBundles.sign(bundle, signer);
  const verdict = AuditBundles.verify(signed, { trustStore });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(AuditBundles.digest(bundle), AuditBundles.digest(bundle));
  assert.equal(AuditBundles.digest(bundle).length, 64);
});

test('m16-bundle-tamper：改事件 / 改回执 / 重复会话分别被拒', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'k' });
  const events = [eventOf('s', 1), eventOf('s', 2)];
  const chain = await chainFor('s', 2, signer);
  const bundle = AuditBundles.build({ runs: [{ events, receipts: chain.export() }] });
  assert.equal(AuditBundles.verify(bundle).ok, true);

  const tamperedEvents = bundle.sessions.map((session) => ({
    ...session,
    events: session.events.map((event, index) =>
      index === 0 ? { ...event, payload: { content: 'evil' } } : event,
    ),
  }));
  const eventVerdict = AuditBundles.verify({ ...bundle, sessions: tamperedEvents });
  assert.equal(eventVerdict.ok, false);
  assert.ok(eventVerdict.problems.some((problem) => problem.code === 'CERTIFICATE_INVALID'));

  const receiptForged = bundle.sessions.map((session) => ({
    ...session,
    receipts: session.receipts?.map((receipt, index) =>
      index === 0
        ? { ...receipt, payload: { ...receipt.payload, sessionId: 'evil' } }
        : receipt,
    ),
  }));
  const receiptVerdict = AuditBundles.verify({ ...bundle, sessions: receiptForged });
  assert.equal(receiptVerdict.ok, false);
  assert.ok(receiptVerdict.problems.some((problem) => problem.code === 'RECEIPTS_INVALID'));

  const duplicated = { ...bundle, sessions: [bundle.sessions[0]!, bundle.sessions[0]!] };
  assert.ok(
    AuditBundles.verify(duplicated).problems.some(
      (problem) => problem.code === 'DUPLICATE_SESSION',
    ),
  );
});

test('m16-bundle-graph：图节点缺失 / 委派哈希错位被拒', async () => {
  const events = [eventOf('root', 1), eventOf('root', 2, { childSessionId: 'child' })];
  const childEvents = [eventOf('child', 1)];
  const graph = ExecutionGraphs.build({
    runs: [{ events }, { events: childEvents }],
    edges: [
      {
        parentSessionId: 'root',
        childSessionId: 'child',
        delegationEventHash: EventMerkle.leafHash(events[1]!),
      },
    ],
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  const bundle = AuditBundles.build({
    runs: [{ events }, { events: childEvents }],
    graph,
    exportedAt: '2026-11-06T00:00:00.000Z',
  });
  assert.equal(AuditBundles.verify(bundle).ok, true);

  const badEdge = {
    ...graph,
    edges: [{ ...graph.edges[0]!, delegationEventHash: '0'.repeat(64) }],
  };
  const verdict = AuditBundles.verify({ ...bundle, graph: badEdge });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'GRAPH_INVALID'));

  const missingSession = AuditBundles.verify({
    ...bundle,
    sessions: [bundle.sessions[0]!],
  });
  assert.equal(missingSession.ok, false);
  assert.ok(missingSession.problems.some((problem) => problem.code === 'GRAPH_INVALID'));
});

test('m16-bundle-global-chain：证书绑定的是全局链的签发时前缀', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'global-kid' });
  const trustStore = { 'global-kid': signer.publicSpki() };
  const chain = new ReceiptChain({ issuerId: 'global-issuer', signer });
  const eventsA = [eventOf('a', 1)];
  const eventsB = [eventOf('b', 1)];
  await chain.append({ sessionId: 'a', action: { kind: 'checkpoint', label: 'a', eventCount: 1 } });
  await chain.append({ sessionId: 'a', action: { kind: 'checkpoint', label: 'a2', eventCount: 2 } });
  const certA = buildCertificateFor(eventsA, chain.export());
  await chain.append({ sessionId: 'b', action: { kind: 'checkpoint', label: 'b', eventCount: 3 } });
  await chain.append({ sessionId: 'b', action: { kind: 'checkpoint', label: 'b2', eventCount: 4 } });
  const certB = buildCertificateFor(eventsB, chain.export());
  const bundle = AuditBundles.build({
    runs: [
      { events: eventsA, certificate: certA },
      { events: eventsB, certificate: certB },
    ],
    receipts: chain.export(),
    exportedAt: '2026-11-06T00:00:00.000Z',
  });
  const verdict = AuditBundles.verify(bundle, { trustStore });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));

  // 改全局链中第一条：前缀尾哈希必不匹配 + 链断。
  const tampered = chain.export().map((receipt, index) =>
    index === 0 ? { ...receipt, payload: { ...receipt.payload, sessionId: 'evil' } } : receipt,
  );
  const bad = AuditBundles.verify({ ...bundle, receipts: tampered }, { trustStore });
  assert.equal(bad.ok, false);
  assert.ok(
    bad.problems.some(
      (problem) =>
        problem.code === 'RECEIPTS_INVALID' || problem.code === 'RECEIPT_BINDING_MISMATCH',
    ),
  );
});

test('m16-bundle-signature：整包签名可离线验，事后加会话被拒，无信任根如实标未证明', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'bundle-sign' });
  const trustStore = { 'bundle-sign': signer.publicSpki() };
  const events = [eventOf('s', 1)];
  const bundle = AuditBundles.build({ runs: [{ events }], exportedAt: '2026-11-06T00:00:00.000Z' });
  const signed = await AuditBundles.sign(bundle, signer);
  assert.equal(AuditBundles.verify(signed, { trustStore }).ok, true);
  assert.ok(
    AuditBundles.verify(signed).problems.some((problem) => problem.code === 'UNPROVEN_ORIGIN'),
  );

  const forged = {
    bundle: {
      ...bundle,
      sessions: [
        ...bundle.sessions,
        {
          sessionId: 'fake',
          events: [eventOf('fake', 1)],
          certificate: bundle.sessions[0]!.certificate,
        },
      ],
    },
    signature: signed.signature,
  };
  const verdict = AuditBundles.verify(forged, { trustStore });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('m43-audit-bundle-reliability：包级可靠性摘要可复核', () => {
  const events = [eventOf('reliability', 1)];
  const reliability = {
    generatedAt: '2026-11-09T00:00:00.000Z',
    sampleSize: 3,
    passAt1: 2 / 3,
    passAtK: true,
    passAllK: false,
    tokensPerSolved: 300,
    digest: 'a'.repeat(64),
  };
  const bundle = AuditBundles.build({ runs: [{ events }], reliability });
  assert.deepEqual(bundle.reliability, reliability);
  assert.equal(AuditBundles.verify(bundle).ok, true);
});
