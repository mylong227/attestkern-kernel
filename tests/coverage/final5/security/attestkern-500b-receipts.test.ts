/**
 * 覆盖补收口（批次 500b）：回执域残余分支。
 *
 * 基线（rows11）覆盖的是「全量套件跑完后的残余」；本文件只补全量套件里**没有**
 * 走到的出口，验证命令固定为「本文件 + 对应行为主驱动（≤6 个显式测试文件）」：
 *  - `receipts/jcs.ts`：孤立代理项、超深嵌套、非纯 JSON 原型的 fail-closed；
 *  - `receipts/executionCertificate/executionCertificates.ts`：工具面摘要、绑定
 *    merkleRoot 不符、字符串/Buffer 两种公钥材料；
 *  - `receipts/executionGraph/executionGraphs.ts`：可选 run 字段、缺省 issuedAt、
 *    委派哈希命中但未提子会话；
 *  - `receipts/receiptPolicy.ts`：畸形包 / 缺 seq / 缺绑定 / 缺锚的 fail-closed；
 *  - `receipts/aatExporter.ts`：委派记录带 expiresAt 的映射；
 *  - `receipts/auditPack/auditPacks.ts`：摘要签名用 Buffer 信任根（另一侧）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { AuditPack } from '../../../../src/contracts/ports/receipts/auditPack.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { AatExporter } from '../../../../src/kernel/receipts/aatExporter.ts';
import { AuditPacks } from '../../../../src/kernel/receipts/auditPack/auditPacks.ts';
import { EventMerkle } from '../../../../src/kernel/receipts/eventMerkle.ts';
import { ExecutionCertificates } from '../../../../src/kernel/receipts/executionCertificate/executionCertificates.ts';
import { ExecutionGraphs } from '../../../../src/kernel/receipts/executionGraph/executionGraphs.ts';
import { Jcs,JcsError } from '../../../../src/kernel/receipts/jcs.ts';
import { ReceiptChain } from '../../../../src/kernel/receipts/receiptChain.ts';
import { JoseReceiptSigner } from '../../../../src/kernel/receipts/anchors/joseSigner/joseReceiptSigner.ts';
import { ReceiptPolicy } from '../../../../src/kernel/receipts/receiptPolicy.ts';

/** 造会话事件。 */
const eventOf = (sessionId: string, seq: number, content = `c-${String(seq)}`): SessionEvent => ({
  id: `${sessionId}-${String(seq)}`,
  type: 'user',
  sessionId,
  timestamp: '2026-12-06T00:00:00.000Z',
  seq,
  payload: { content },
});

/** 造回执绑定承诺。 */
const bindingOf = (merkleRoot?: string): {
  issuerId: string;
  receiptCount: number;
  tailHash: string;
  merkleRoot?: string;
} => ({
  issuerId: 'issuer-1',
  receiptCount: 1,
  tailHash: 'a'.repeat(64),
  ...(merkleRoot !== undefined ? { merkleRoot } : {}),
});

test('Jcs：孤立代理项转义、超深嵌套与非纯 JSON 原型均 fail-closed', () => {
  assert.equal(Jcs.serialize('\uD800'), '"\\ud800"', '孤立高位代理项必须转义');

  let nested: unknown = 'leaf';
  for (let i = 0; i <= Jcs.MAX_DEPTH + 2; i += 1) nested = { n: nested };
  assert.throws(() => Jcs.serialize(nested), (error: unknown) => error instanceof JcsError);

  assert.throws(() => Jcs.serialize(new Date()), /不是纯 JSON 对象/u);
  const bare = Object.create(Object.create(null)) as Record<string, unknown>;
  bare['a'] = 1;
  assert.throws(() => Jcs.serialize(bare), /unknown/u, '无 constructor 的原型回退 unknown');
});

test('ExecutionCertificates：工具面摘要、绑定 merkleRoot 不符、字符串与 Buffer 信任根', async () => {
  const events = [eventOf('sess-1', 1), eventOf('sess-1', 2)];
  const withTools = ExecutionCertificates.build({
    events,
    tools: [{ name: 'shell', description: 'run', parameters: { type: 'object', properties: {} } }],
    issuedAt: '2026-12-06T00:00:00.000Z',
  });
  assert.equal(typeof withTools.toolSurfaceDigest, 'string');
  assert.equal(withTools.toolSurfaceDigest?.length, 64);

  const certificate = ExecutionCertificates.build({
    events,
    receipt: bindingOf(),
    issuedAt: '2026-12-06T00:00:00.000Z',
  });
  const mismatched = ExecutionCertificates.verify(events, certificate, {
    receipt: bindingOf('b'.repeat(64)),
  });
  assert.ok(
    mismatched.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'),
    '期望的 merkleRoot 在证书里缺失 ⇒ 绑定不符',
  );

  const boundWithRoot = ExecutionCertificates.build({
    events,
    receipt: bindingOf('c'.repeat(64)),
    issuedAt: '2026-12-06T00:00:00.000Z',
  });
  assert.equal(
    ExecutionCertificates.verify(events, boundWithRoot, { receipt: bindingOf('c'.repeat(64)) }).ok,
    true,
    '双方 merkleRoot 一致 ⇒ 绑定通过',
  );
  assert.ok(
    ExecutionCertificates.verify(events, boundWithRoot, { receipt: bindingOf('d'.repeat(64)) })
      .problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH'),
    '双方 merkleRoot 不一致 ⇒ 绑定不符',
  );
  assert.equal(
    ExecutionCertificates.verify(events, boundWithRoot, { receipt: bindingOf() }).ok,
    true,
    '期望未声明 merkleRoot ⇒ 不作该字段比对',
  );

  const signer = await JoseReceiptSigner.create({ kid: 'kid-cert' });
  const signed = await ExecutionCertificates.sign(certificate, signer);
  const pem = signer.publicSpki();
  assert.equal(
    ExecutionCertificates.verify(events, signed, { trustStore: { 'kid-cert': pem } }).ok,
    true,
    '字符串 PEM 信任根',
  );
  assert.equal(
    ExecutionCertificates.verify(events, signed, {
      trustStore: { 'kid-cert': Buffer.from(pem) },
    }).ok,
    true,
    'Buffer 信任根',
  );
  assert.equal(
    ExecutionCertificates.verify(events, signed, { trustStore: { 'kid-cert': 'not-a-key' } })
      .signatureChecked,
    true,
    '非法材料也算「检查过」（结论为失败）',
  );
});

test('ExecutionGraphs：可选 run 字段 / 缺省 issuedAt / 委派哈希命中但未提子会话', () => {
  const parentEvents = [eventOf('parent-session', 1, 'delegated to nobody')];
  const childEvents = [eventOf('child-session', 1)];

  const graph = ExecutionGraphs.build({
    runs: [
      { events: parentEvents, sessionId: 'parent-session', receipt: bindingOf() },
      { events: childEvents, sessionId: 'child-session' },
    ],
    edges: [{ parentSessionId: 'parent-session', childSessionId: 'child-session' }],
    issuedAt: '2026-12-06T00:00:00.000Z',
  });
  assert.equal(graph.issuedAt, '2026-12-06T00:00:00.000Z');
  assert.equal(graph.nodes.length, 2);

  const defaulted = ExecutionGraphs.build({
    runs: [{ events: parentEvents }],
    edges: [],
  });
  assert.equal(typeof defaulted.issuedAt, 'string');

  const anchoredEdge = {
    parentSessionId: 'parent-session',
    childSessionId: 'child-session',
    delegationEventHash: EventMerkle.leafHash(parentEvents[0]!),
  };
  const anchored = ExecutionGraphs.build({
    runs: [{ events: parentEvents }, { events: childEvents }],
    edges: [anchoredEdge],
    issuedAt: '2026-12-06T00:00:00.000Z',
  });
  assert.ok(
    ExecutionGraphs.verify(anchored, [{ events: parentEvents }, { events: childEvents }]).problems.some(
      (problem) => problem.code === 'DELEGATION_MISMATCH',
    ),
    '哈希命中但载荷未提子会话 ⇒ DELEGATION_MISMATCH',
  );
  assert.ok(
    ExecutionGraphs.verify(anchored, [{ events: childEvents }]).problems.some(
      (problem) => problem.code === 'DELEGATION_MISMATCH',
    ),
    '父会话事件流缺席 ⇒ 委派哈希不可锚定',
  );
});

test('ReceiptPolicy：畸形包 / 缺 seq / 缺绑定 / 缺锚全部 fail-closed', () => {
  const malformed = ReceiptPolicy.verify(
    { issuerId: 'i', exportedAt: '2026-12-06T00:00:00.000Z', receipts: [{}] } as unknown as AuditPack,
    undefined,
    undefined,
    { expectedCounterpartyEnvelopeHash: 'deadbeef' },
  );
  assert.equal(malformed.ok, false);
  assert.ok(
    malformed.problems.some((problem) => problem.code === 'COUNTERPARTY_MISMATCH'),
    '缺 counterpartyBinding 如实报不符',
  );

  const notArray = ReceiptPolicy.verify(
    { issuerId: 'i', exportedAt: 'x', receipts: null } as unknown as AuditPack,
  );
  assert.equal(notArray.ok, false, 'receipts 非数组不得抛裸异常');

  const plain: AuditPack = {
    issuerId: 'i',
    exportedAt: '2026-12-06T00:00:00.000Z',
    receipts: [],
  };
  const empty = ReceiptPolicy.verify(plain);
  assert.equal(empty.ok, false, '空包真空不合格');
  assert.equal(empty.compliant, false, '无锚定 ⇒ 合规档 false（&& 短路另一侧）');
});

test('AatExporter：委派记录带 expiresAt 时导出 expires_at', () => {
  const delegation: SessionEvent = {
    id: 'e-audit',
    type: 'audit',
    sessionId: 'sess-aat',
    timestamp: '2026-12-06T00:00:00.000Z',
    seq: 1,
    payload: {
      record: {
        kind: 'delegation',
        at: '2026-12-06T00:00:00.000Z',
        delegationId: 'd-1',
        parentAgentId: 'agent-a',
        childAgentId: 'agent-b',
        scopeDigest: 'f'.repeat(64),
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
      prevHash: null,
      hash: 'f'.repeat(64),
    },
  };
  const result = AatExporter.build([delegation], {
    now: new Date('2026-12-06T00:00:00.000Z'),
  });
  const record = result.records[0];
  assert.equal(record?.actionType, 'delegation');
  assert.deepEqual(record?.actionDetail['expires_at'], '2030-01-01T00:00:00.000Z');
});

test('AuditPacks：摘要签名用 Buffer 信任根也走真实验签', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'kid-buffer' });
  const chain = new ReceiptChain({
    issuerId: 'issuer-buffer',
    signer,
    now: () => '2026-12-06T00:00:00.000Z',
  });
  await chain.append({
    sessionId: 's',
    action: { kind: 'checkpoint', label: 'cp', eventCount: 0 },
  });
  const pack: AuditPack = {
    issuerId: 'issuer-buffer',
    exportedAt: '2026-12-06T00:00:00.000Z',
    receipts: chain.export(),
  };
  const signed = await chain.signSummary();
  const verdict = AuditPacks.verify(
    pack,
    { 'kid-buffer': Buffer.from(signer.publicSpki()) },
    signed,
  );
  assert.equal(verdict.commitmentChecked, true, 'Buffer 公钥材料必须真正验签');
});
