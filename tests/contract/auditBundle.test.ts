/**
 * 契约测试：审计包（单文件离线复核，M16）。
 *
 * 锁：事件证书 / 回执链尾 / 执行图 / 整包签名四层在一次复核里全部生效；
 * 任一层被篡改都返回对应问题码。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signSync, verify as verifySync } from 'node:crypto';
import { test } from 'vitest';

import { JoseReceiptSigner, ReceiptChain, type SessionEvent } from '../../src/index.ts';
import { ReliabilityReports } from '../../src/eval.ts';
import {
  AuditEvidenceComposer,
  AuditPacks,
  AuditBundles,
  ExecutionCertificates,
  ExecutionGraphs,
  EventMerkle,
  EvidenceEnvelopeBuilder,
  EvidenceVerifier,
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
  const rootEvents = [eventOf('root', 1), eventOf('root', 2, {
    delegations: [null, 1, [[[[[[[['unrelated']]]]]]]], { childSessionId: 'child' }],
  })];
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

  const report = ReliabilityReports.build({
    runs: [{ ok: true, tokens: 30, wallMs: 100 }],
    timeHorizon: { overall: { samples: 1 }, byTier: { L1: { samples: 1 }, L2: { samples: 0 }, L3: { samples: 0 } } },
  }, new Date(bundle.exportedAt));
  assert.equal(report.timeHorizon?.overall.samples, 1);
  const reliability = ReliabilityReports.summaryForAat(report);
  const withMetrics = { ...bundle, reliability };
  const digest = AuditEvidenceComposer.coreDigest(withMetrics);
  assert.notEqual(digest, AuditEvidenceComposer.coreDigest(bundle));
  assert.notEqual(digest, AuditEvidenceComposer.coreDigest({ ...withMetrics, graph: undefined }));
  assert.notEqual(digest, AuditEvidenceComposer.coreDigest({
    ...withMetrics, reliability: { ...reliability, tokensPerSolved: 999 },
  }));
});

test('m16-bundle-evidence：证据信封未带信任回调时 fail-closed，正确回调验证通过', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'bundle-evidence' });
  const trustStore = { 'bundle-evidence': signer.publicSpki() };
  const events = [eventOf('evidence', 1)];
  const chain = await chainFor('evidence', 1, signer);
  const keyPair = generateKeyPairSync('ed25519');
  const baseBundle = AuditBundles.build({
    runs: [{ events, receipts: chain.export() }],
    exportedAt: '2026-12-16T00:00:00Z',
  });
  const evidence = EvidenceEnvelopeBuilder.seal({
    statement: AuditEvidenceComposer.compose(baseBundle),
    payloadType: 'application/vnd.in-toto+json',
    signerId: 'external-signer',
    sign: (bytes) => signSync(null, bytes, keyPair.privateKey),
    anchors: [{ kind: 'rekor', value: 'proof', anchoredAt: '2026-12-16T00:00:00Z' }],
  });
  assert.ok(evidence);
  const bundle = AuditBundles.build({
    runs: [{ events, receipts: chain.export() }],
    evidence,
    exportedAt: '2026-12-16T00:00:00Z',
  });
  const signed = await AuditBundles.sign(bundle, signer);
  const untrusted = AuditBundles.verify(signed, { trustStore });
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.problems.some((problem) => problem.code === 'EVIDENCE_INVALID'));
  const verified = AuditBundles.verify(signed, {
    trustStore,
    verifyEvidence: (signerId, bytes, signature) =>
      signerId === 'external-signer' && verifySync(null, bytes, keyPair.publicKey, signature),
    verifyEvidenceAnchor: (anchor, payloadHash) => anchor.value === 'proof' && /^[a-f0-9]{64}$/u.test(payloadHash),
  });
  assert.equal(verified.ok, true, JSON.stringify(verified.problems));
  const options = {
    trustStore,
    requireEvidence: true,
    evidenceTrustStore: { 'external-signer': keyPair.publicKey.export({ format: 'pem', type: 'spki' }).toString() },
    verifyEvidenceAnchor: () => true,
  };
  assert.equal(AuditBundles.verify(signed, options).ok, true);
  const missing = AuditBundles.verify(await AuditBundles.sign(baseBundle, signer), options);
  assert.ok(missing.problems.some(({ code }) => code === 'EVIDENCE_MISSING'));
  const swapped = await AuditBundles.sign({ ...bundle, exportedAt: '2026-12-17T00:00:00Z' }, signer);
  const mismatch = AuditBundles.verify(swapped, options);
  assert.deepEqual(mismatch.problems.map(({ code }) => code), ['EVIDENCE_INVALID']);
  assert.equal(AuditEvidenceComposer.coreDigest(baseBundle), AuditEvidenceComposer.coreDigest(bundle));
  for (const payload of ['{', '{}']) {
    assert.equal(AuditEvidenceComposer.matches(bundle, { ...evidence, payload }), false);
  }
  for (const keys of [{}, { 'external-signer': ' ' }, { 'external-signer': 'invalid' }]) {
    const result = EvidenceVerifier.verifyEd25519(evidence, keys, undefined, options.verifyEvidenceAnchor);
    assert.ok(result.reasons.includes('BAD_SIGNATURE'));
  }
  assert.deepEqual(EvidenceVerifier.verifyEd25519(evidence, null as never).reasons, ['INVALID_TRUST_STORE']);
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

test('R4/p04-3：嵌套畸形材料回 MALFORMED_* 机读码，不抛裸 TypeError', () => {
  const events = [eventOf('s', 1)];
  const bundle = AuditBundles.build({ runs: [{ events }], exportedAt: '2026-11-06T00:00:00.000Z' });
  const verifyRaw = (value: unknown) =>
    AuditBundles.verify(value as unknown as Parameters<typeof AuditBundles.verify>[0]);

  // 信封签名块为 null：旧实现对 signature.kid 裸解引用 ⇒ TypeError。
  const nullSignature = verifyRaw({ bundle, signature: null });
  assert.equal(nullSignature.ok, false);
  assert.equal(nullSignature.signatureChecked, false);
  assert.ok(nullSignature.problems.some((problem) => problem.code === 'MALFORMED_BUNDLE'));

  // 回执信封缺 payload：旧实现在 receiptBindingOf 里读 payload.issuerId ⇒ TypeError。
  const badReceipts = verifyRaw({
    ...bundle,
    sessions: [{ ...bundle.sessions[0]!, receipts: [{}] }],
  });
  assert.equal(badReceipts.ok, false);
  assert.ok(badReceipts.problems.some((problem) => problem.code === 'MALFORMED_BUNDLE'));

  // 执行图畸形（nodes 不是数组）：旧实现在 verifyGraph 的 map 上 ⇒ TypeError。
  const badGraph = verifyRaw({
    ...bundle,
    graph: { version: 1, exportedAt: 'x', sessions: [], nodes: 'not-an-array' },
  });
  assert.equal(badGraph.ok, false);
  assert.ok(
    badGraph.problems.some(
      (problem) => problem.code === 'MALFORMED_BUNDLE' || problem.code === 'GRAPH_INVALID',
    ),
  );
});

test('R4/p02-4：包级 signatureChecked 计入图签名（图验过不能被汇总吞掉）', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'graph-count' });
  const trustStore = { 'graph-count': signer.publicSpki() };
  const rootEvents = [eventOf('root', 1), eventOf('root', 2, { childSessionId: 'child' })];
  const childEvents = [eventOf('child', 1)];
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
  const signedGraph = await ExecutionGraphs.sign(graph, signer);
  const bundle = AuditBundles.build({
    runs: [{ events: rootEvents }, { events: childEvents }],
    graph: signedGraph as unknown as import('../../src/receipts.ts').ExecutionGraph,
    exportedAt: '2026-11-06T00:00:00.000Z',
  });

  const unchecked = AuditBundles.verify(bundle);
  assert.equal(unchecked.signatureChecked, false, '没给信任根 = 图签名没查过');
  assert.equal(unchecked.ok, false, '图签名存在但来源未证明（UNPROVEN_ORIGIN）不得判 ok');
  assert.ok(
    unchecked.problems.some(
      (problem) => problem.code === 'GRAPH_INVALID' && problem.detail.includes('UNPROVEN_ORIGIN'),
    ),
    JSON.stringify(unchecked.problems),
  );

  const checked = AuditBundles.verify(bundle, { trustStore });
  assert.equal(checked.ok, true, JSON.stringify(checked.problems));
  assert.equal(checked.signatureChecked, true, '唯一签名材料是图签名：查过即应计为 true');
});

test('审计归档：固定时间下签名字节一致，会话和全局回执均经注入的验证器同步复核', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'bundle-instance' });
  const trustStore = { [signer.kid]: signer.publicSpki() };
  const anchorTrust = { kind: 'spki' as const, publicKeyPem: signer.publicSpki() };
  const receipts = (await chainFor('isolated', 1, signer)).export();
  const input = { runs: [{ events: [eventOf('isolated', 1)], receipts }], receipts };
  const exportedAt = '2026-11-06T12:00:00.000Z';
  let calls = 0;
  const service = new AuditBundles({
    verify: (pack, trust, expected, tsa) => {
      calls += 1;
      assert.equal(trust, trustStore);
      assert.equal(tsa, anchorTrust);
      return AuditPacks.verify(pack, trust, expected, tsa);
    },
  }, () => new Date(exportedAt));
  const built = service.build(input);
  const reference = AuditBundles.build({ ...input, exportedAt });
  assert.deepEqual(built, reference);
  assert.equal(AuditBundles.digest(built), AuditBundles.digest(reference));
  const signed = await AuditBundles.sign(built, signer);
  assert.deepEqual(signed.signature, (await AuditBundles.sign(reference, signer)).signature);
  assert.equal(service.verify(signed, { trustStore, anchorTrust }).ok, true);
  assert.equal(calls, 2);
});
