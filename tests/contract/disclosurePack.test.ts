/**
 * 契约测试：选择性披露包（M18）。
 *
 * 锁：只交子集仍可验——roundtrip / 最小化（未选事件与多余回执不出包）/
 * 篡改矩阵（事件/证明/证书/前缀/签名逐项检出）/ 回执前缀绑定 / 签名语义。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { JoseReceiptSigner, ReceiptChain, type SessionEvent } from '../../src/index.ts';
import { SelectiveReceiptProofs } from '../../src/receipts.ts';
import {
  DisclosurePacks,
  ExecutionCertificates,
  EventMerkle,
  type ActionReceipt,
  type DisclosurePack,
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

/** 用全局链当前前缀构造证书（与 m16-bundle-global-chain 同一构造法）。 */
const buildCertificateFor = (
  events: readonly SessionEvent[],
  receipts: readonly ActionReceipt[],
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

/** 两会话 + 全局链交错追加：证书 A 绑定前缀 2，证书 B 绑定前缀 4。 */
const twoSessionFixture = async (signer: JoseReceiptSigner) => {
  const chain = new ReceiptChain({ issuerId: 'disclose-issuer', signer });
  const eventsA = [eventOf('a', 1), eventOf('a', 2), eventOf('a', 3)];
  const eventsB = [eventOf('b', 1), eventOf('b', 2)];
  await chain.append({ sessionId: 'a', action: { kind: 'checkpoint', label: 'a1', eventCount: 1 } });
  await chain.append({ sessionId: 'a', action: { kind: 'checkpoint', label: 'a2', eventCount: 2 } });
  const certA = buildCertificateFor(eventsA, chain.export());
  await chain.append({ sessionId: 'b', action: { kind: 'checkpoint', label: 'b1', eventCount: 3 } });
  await chain.append({ sessionId: 'b', action: { kind: 'checkpoint', label: 'b2', eventCount: 4 } });
  const certB = buildCertificateFor(eventsB, chain.export());
  return { chain, eventsA, eventsB, certA, certB };
}

test('m18-disclosure-roundtrip：子集事件 + 证明 + 前缀 + 签名一次复核通过', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'disclose-kid' });
  const trustStore = { 'disclose-kid': signer.publicSpki() };
  const { chain, eventsA, eventsB, certA, certB } = await twoSessionFixture(signer);
  const pack = DisclosurePacks.build({
    runs: [
      { events: eventsA, indices: [0, 2], certificate: certA },
      { events: eventsB, indices: [1], certificate: certB },
    ],
    receipts: chain.export(),
    exportedAt: '2026-11-06T00:00:00.000Z',
  });
  const signed = await DisclosurePacks.sign(pack, signer);
  const verdict = DisclosurePacks.verify(signed, { trustStore });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));

  // 摘要确定性（同输入同摘要，64 hex）。
  assert.equal(DisclosurePacks.digest(pack), DisclosurePacks.digest(pack));
  assert.equal(DisclosurePacks.digest(pack).length, 64);

  // 披露事件按升序排列，且证明锚定证书根（verifyDisclosurePack 已核；这里钉形状）。
  assert.deepEqual(
    pack.sessions[0]!.disclosed.map((entry) => entry.proof.index),
    [0, 2],
  );
});

test('m18-disclosure-minimal：未选事件与超出绑定的回执不出包', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'minimal-kid' });
  const { chain, eventsA, eventsB, certA, certB } = await twoSessionFixture(signer);
  const fullReceipts = chain.export();
  const pack = DisclosurePacks.build({
    runs: [
      { events: eventsA, indices: [1], certificate: certA },
      { events: eventsB, indices: [0], certificate: certB },
    ],
    receipts: fullReceipts,
    exportedAt: '2026-11-06T00:00:00.000Z',
  });

  // 未选事件不出包。
  const eventIds = pack.sessions.flatMap((session) => session.disclosed.map((d) => d.event.id));
  assert.deepEqual(eventIds.sort(), ['a-e2', 'b-e1']);
  // 回执前缀裁剪到包内证书的最大绑定条数：只带 certA（绑定 2）时前缀 2 条，全链 5 条也不多带。
  await chain.append({ sessionId: 'a', action: { kind: 'checkpoint', label: 'a3', eventCount: 5 } });
  const trimmed = DisclosurePacks.build({
    runs: [{ events: eventsA, indices: [0], certificate: certA }],
    receipts: chain.export(),
    exportedAt: '2026-11-06T00:00:00.000Z',
  });
  assert.equal(trimmed.receipts?.length, 2);

  // 体量对照：同材料的披露包应小于全量审计包形状（事件总数 5 → 披露 2）。
  assert.equal(
    pack.sessions.reduce((total, session) => total + session.disclosed.length, 0),
    2,
  );
});

/** 测试用深度可变视图：篡改矩阵在本文件内改写包体，不改变交付物的只读契约。 */
type DeepMutable<T> = T extends readonly (infer U)[]
  ? DeepMutable<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: DeepMutable<T[K]> }
    : T;

const clonePack = (pack: DisclosurePack): DeepMutable<DisclosurePack> => {
  return JSON.parse(JSON.stringify(pack)) as DeepMutable<DisclosurePack>;
}

test('m18-disclosure-tamper：改事件/换事件/改证明/改证书/跨会话注入逐项检出', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'tamper-kid' });
  const { chain, eventsA, eventsB, certA, certB } = await twoSessionFixture(signer);
  const base = {
    runs: [
      { events: eventsA, indices: [0, 2], certificate: certA },
      { events: eventsB, indices: [0], certificate: certB },
    ],
    receipts: chain.export(),
    exportedAt: '2026-11-06T00:00:00.000Z',
  };
  const pack = DisclosurePacks.build(base);
  assert.equal(DisclosurePacks.verify(pack).ok, true);

  const clone = clonePack;

  // 1) 披露事件内容被改 → 包含证明失效。
  const contentTampered = clone(pack);
  const entry = contentTampered.sessions[0]!.disclosed[0]!;
  contentTampered.sessions[0]!.disclosed[0] = {
    ...entry,
    event: { ...entry.event, payload: { content: 'evil' } },
  };
  const contentVerdict = DisclosurePacks.verify(contentTampered);
  assert.equal(contentVerdict.ok, false);
  assert.ok(contentVerdict.problems.some((problem) => problem.code === 'PROOF_INVALID'));

  // 2) 换成同流另一条事件（下标对不上）→ 证明失效。
  const swapped = clone(pack);
  const first = swapped.sessions[0]!.disclosed[0]!;
  swapped.sessions[0]!.disclosed[0] = { ...first, event: eventsA[1]! };
  const swappedVerdict = DisclosurePacks.verify(swapped);
  assert.equal(swappedVerdict.ok, false);
  assert.ok(swappedVerdict.problems.some((problem) => problem.code === 'PROOF_INVALID'));

  // 3) 兄弟哈希被改 → 根重算不符。
  const siblingsTampered = clone(pack);
  const proof = siblingsTampered.sessions[0]!.disclosed[0]!.proof;
  siblingsTampered.sessions[0]!.disclosed[0] = {
    event: pack.sessions[0]!.disclosed[0]!.event,
    proof: { ...proof, siblings: proof.siblings.map(() => '0'.repeat(64)) },
  };
  const siblingsVerdict = DisclosurePacks.verify(siblingsTampered);
  assert.equal(siblingsVerdict.ok, false);
  assert.ok(siblingsVerdict.problems.some((problem) => problem.code === 'PROOF_INVALID'));

  // 4) 证书根被改 → 所有证明锚定失败。
  const rootTampered = clone(pack);
  rootTampered.sessions[0]!.certificate = {
    ...rootTampered.sessions[0]!.certificate,
    eventRoot: '0'.repeat(64),
  };
  const rootVerdict = DisclosurePacks.verify(rootTampered);
  assert.equal(rootVerdict.ok, false);
  assert.ok(rootVerdict.problems.some((problem) => problem.code === 'PROOF_INVALID'));

  // 5) 跨会话事件注入 → SESSION_MISMATCH。
  const injected = clone(pack);
  injected.sessions[1]!.disclosed[0] = {
    ...injected.sessions[1]!.disclosed[0]!,
    event: eventsA[0]!,
  };
  const injectedVerdict = DisclosurePacks.verify(injected);
  assert.equal(injectedVerdict.ok, false);
  assert.ok(injectedVerdict.problems.some((problem) => problem.code === 'SESSION_MISMATCH'));

  // 6) 下标越界（≥ eventCount）→ PROOF_INVALID。
  const outOfRange = clone(pack);
  outOfRange.sessions[0]!.disclosed[0]!.proof.index = certA.eventCount;
  const rangeVerdict = DisclosurePacks.verify(outOfRange);
  assert.equal(rangeVerdict.ok, false);
  assert.ok(rangeVerdict.problems.some((problem) => problem.code === 'PROOF_INVALID'));

  // 7) 重复下标 → PROOF_INVALID。
  const duplicated = clone(pack);
  duplicated.sessions[0]!.disclosed = [
    duplicated.sessions[0]!.disclosed[0]!,
    duplicated.sessions[0]!.disclosed[0]!,
  ];
  const dupVerdict = DisclosurePacks.verify(duplicated);
  assert.equal(dupVerdict.ok, false);
  assert.ok(dupVerdict.problems.some((problem) => problem.code === 'PROOF_INVALID'));
});

test('m18-disclosure-receipts：前缀裁剪过短/篡改/整项删除与无绑定省略', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'receipt-kid' });
  const trustStore = { 'receipt-kid': signer.publicSpki() };
  const { chain, eventsA, eventsB, certA, certB } = await twoSessionFixture(signer);
  const base = {
    runs: [
      { events: eventsA, indices: [0], certificate: certA },
      { events: eventsB, indices: [0], certificate: certB },
    ],
    receipts: chain.export(),
    exportedAt: '2026-11-06T00:00:00.000Z',
  };
  const pack = DisclosurePacks.build(base);
  assert.equal(DisclosurePacks.verify(pack, { trustStore }).ok, true);

  // 1) 前缀裁到 2 条（证书 B 绑定 4）→ 绑定超出前缀。
  const overTrimmed = { ...pack, receipts: pack.receipts?.slice(0, 2) };
  const trimVerdict = DisclosurePacks.verify(overTrimmed, { trustStore });
  assert.equal(trimVerdict.ok, false);
  assert.ok(trimVerdict.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'));

  // 2) 前缀里改一条回执 → 链断。
  const tamperedChain = pack.receipts!.map((receipt, index) =>
    index === 1 ? { ...receipt, payload: { ...receipt.payload, sessionId: 'evil' } } : receipt,
  );
  const chainVerdict = DisclosurePacks.verify({ ...pack, receipts: tamperedChain }, { trustStore });
  assert.equal(chainVerdict.ok, false);
  assert.ok(
    chainVerdict.problems.some(
      (problem) => problem.code === 'RECEIPTS_INVALID' || problem.code === 'RECEIPT_BINDING_MISMATCH',
    ),
  );

  // 3) 整项删除前缀（证书有绑定）→ 绑定不可核对。
  const noPrefix = { ...pack, receipts: undefined };
  const missingVerdict = DisclosurePacks.verify(noPrefix, { trustStore });
  assert.equal(missingVerdict.ok, false);
  assert.ok(missingVerdict.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'));

  // 4) 证书无绑定 + 提供全链 → 回执整项省略（最小披露），复核通过。
  const unbound = DisclosurePacks.build({
    runs: [
      {
        events: eventsA,
        indices: [0],
        certificate: ExecutionCertificates.build({
          events: eventsA,
          issuedAt: '2026-11-06T00:00:00.000Z',
        }),
      },
    ],
    receipts: chain.export(),
    exportedAt: '2026-11-06T00:00:00.000Z',
  });
  assert.equal(unbound.receipts, undefined);
  assert.equal(DisclosurePacks.verify(unbound, { trustStore }).ok, true);

  // 5) 绑定超出提供链长 → 构建期即拒（悬空承诺不成立）。
  assert.throws(
    () =>
      DisclosurePacks.build({
        runs: [{ events: eventsA, indices: [0], certificate: certB }],
        receipts: chain.export().slice(0, 2),
      }),
    /悬空承诺/u,
  );
});

test('披露包区分无绑定、空前缀和按会话选择性披露', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'mixed' });
  const trustStore = { mixed: signer.publicSpki() };
  const { chain, eventsA, eventsB, certA, certB } = await twoSessionFixture(signer);
  const exportedAt = '2026-11-06T00:00:00.000Z';
  const first = { events: eventsA, indices: [0], certificate: certA };
  const second = { events: eventsB, indices: [0], certificate: certB };
  assert.throws(() => DisclosurePacks.build({ runs: [first], exportedAt }), /悬空承诺/u);
  const unbound = ExecutionCertificates.build({ events: eventsB, issuedAt: exportedAt });
  const mixed = DisclosurePacks.build({
    runs: [first, { ...second, certificate: unbound }], receipts: chain.export(), exportedAt,
  });
  assert.equal(DisclosurePacks.verify(mixed, { trustStore }).ok, true);
  assert.equal(DisclosurePacks.verify({ ...mixed, receipts: [] }, { trustStore }).ok, false);
  const zero = ExecutionCertificates.build({
    events: eventsA, issuedAt: exportedAt,
    receipt: { issuerId: 'disclose-issuer', receiptCount: 0, tailHash: ReceiptChain.GENESIS },
  });
  const empty = DisclosurePacks.build({ runs: [{ ...first, certificate: zero }], receipts: [], exportedAt });
  const verdict = DisclosurePacks.verify({ ...empty, receipts: [] }, { trustStore });
  assert.ok(!verdict.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'));
  const privatePack = DisclosurePacks.build({ runs: [second], receipts: chain.export(), exportedAt });
  const earlyEvents = [eventOf('early', 1)];
  const earlyCertificate = ExecutionCertificates.build({
    events: earlyEvents, issuedAt: exportedAt,
    receipt: { issuerId: 'disclose-issuer', receiptCount: 0, tailHash: ReceiptChain.GENESIS },
  });
  // 空前缀绑定创世值，但没有任何可用的包含证明，不能据此证明该会话参与了私有链。
  const early = { events: earlyEvents, indices: [0], certificate: earlyCertificate };
  const snapshots = DisclosurePacks.build({
    runs: [early, second], receipts: chain.export(), exportedAt,
  });
  assert.equal(snapshots.sessions[0]?.certificate.receipt?.receiptCount, 0);
  assert.equal(snapshots.sessions[0]?.certificate.receipt?.tailHash, ReceiptChain.GENESIS);
  assert.deepEqual(snapshots.sessions[0]?.receiptDisclosures, []);
  const noMember = DisclosurePacks.verify(snapshots, { trustStore });
  assert.equal(noMember.ok, false);
  assert.ok(noMember.problems.some(problem => problem.code === 'RECEIPT_BINDING_MISMATCH'));
  const combined = { ...mixed, sessions: [mixed.sessions[0]!, privatePack.sessions[0]!] };
  assert.equal(DisclosurePacks.verify(combined, { trustStore }).ok, true);
});

test('m18-disclosure-signature：整包签名语义与审计包一致', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'sign-kid' });
  const trustStore = { 'sign-kid': signer.publicSpki() };
  const events = [eventOf('s', 1), eventOf('s', 2), eventOf('s', 3)];
  const pack = DisclosurePacks.build({
    runs: [{ events, indices: [1] }],
    exportedAt: '2026-11-06T00:00:00.000Z',
  });
  const signed = await DisclosurePacks.sign(pack, signer);
  assert.equal(DisclosurePacks.verify(signed, { trustStore }).ok, true);
  assert.ok(
    DisclosurePacks.verify(signed).problems.some((problem) => problem.code === 'UNPROVEN_ORIGIN'),
  );

  // 事后加会话保持原签名 → 签名失效。
  const forged = {
    pack: {
      ...pack,
      sessions: [
        ...pack.sessions,
        {
          sessionId: 'fake',
          certificate: pack.sessions[0]!.certificate,
          disclosed: [],
        },
      ],
    },
    signature: signed.signature,
  };
  const verdict = DisclosurePacks.verify(forged, { trustStore });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));

  // 未签名包：完整性可验（不含来源声明）。
  assert.equal(DisclosurePacks.verify(pack, { trustStore }).ok, true);

  // 构建期：重复下标与越界下标即抛。
  assert.throws(
    () => DisclosurePacks.build({ runs: [{ events, indices: [1, 1] }] }),
    /重复/u,
  );
  assert.throws(
    () => DisclosurePacks.build({ runs: [{ events, indices: [3] }] }),
    /越界/u,
  );
});

test('m18-disclosure-anchors：披露事件叶子与全流叶子一致（证明源不变式）', async () => {
  const events = [eventOf('s', 1), eventOf('s', 2), eventOf('s', 3), eventOf('s', 4)];
  const pack = DisclosurePacks.build({
    runs: [{ events, indices: [2] }],
    exportedAt: '2026-11-06T00:00:00.000Z',
  });
  const disclosed = pack.sessions[0]!.disclosed[0]!;
  // 证明的叶子 == EventMerkle.leafHash(事件)（收证方用同一函数重算，无需信任披露方）。
  assert.equal(
    disclosed.proof.root,
    pack.sessions[0]!.certificate.eventRoot,
  );
  assert.equal(EventMerkle.leafHash(disclosed.event), EventMerkle.leafHash(events[2]!));
});

test('空披露包不得判 ok（2026-12-12 CR2 H4）', () => {
  const empty = {
    kind: 'disclosure-pack',
    version: 1,
    exportedAt: '2026-11-06T00:00:00.000Z',
    sessions: [],
  } as unknown as DisclosurePack;
  const verdict = DisclosurePacks.verify(empty);
  assert.ok(DisclosurePacks.verify({ ...empty, receipts: [] }).problems.some((p) => p.code === 'EMPTY_PACK'));
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'EMPTY_PACK'));
});

test('空 disclosures 的选择性证明恒假（2026-12-12 CR2 M13）', () => {
  const binding = {
    issuerId: 'issuer',
    receiptCount: 1,
    tailHash: '0'.repeat(64),
    merkleRoot: 'a'.repeat(64),
  };
  assert.equal(SelectiveReceiptProofs.verify(binding, 's', []), false);
});

test('R4/p04-3：披露包签名块畸形 ⇒ MALFORMED_PACK，不抛裸 TypeError', () => {
  const pack: DisclosurePack = {
    kind: 'disclosure-pack',
    version: 1,
    exportedAt: '2026-11-06T00:00:00.000Z',
    sessions: [],
  };
  for (const signature of [null, undefined, 'bad', { alg: 'EdDSA' }]) {
    const verdict = DisclosurePacks.verify({ pack, signature } as never);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.signatureChecked, false);
    assert.ok(
      verdict.problems.some((problem) => problem.code === 'MALFORMED_PACK'),
      `畸形签名必须报 MALFORMED_PACK：${JSON.stringify(verdict.problems)}`,
    );
  }
});
