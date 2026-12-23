/**
 * wave8 / core：回执与出证域的残余盲区。
 *
 * - `Rfc3161CertificateChain`：用 `TestX509` 手写 DER 证书做**真实签名链**，补畸形扩展、
 *   超长链、未知签名算法等拒绝路径（不起子进程 / 不联网）。
 * - `AatExporter`：穷尽分支（缺省值、未知 audit kind、no_rule/failClosed 结果）与畸形输入。
 * - `ProvenanceIssuer`：缺证据载荷、无快照锚点、canonical 的 null 缺省。
 * - `ReceiptAssembler`：签名→未签名混用拒绝、导出路径分支。
 *
 * 临时目录统一前缀 `attestkern-cov-aa-`。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { Rfc3161CertificateChain } from '../../../../src/kernel/receipts/anchors/rfc3161CertificateChain.ts';
import { AatExporter } from '../../../../src/kernel/receipts/aatExporter.ts';
import { ProvenanceIssuer } from '../../../../src/kernel/governance/provenanceIssuer.ts';
import { HashChainPromotionLedger } from '../../../../src/kernel/governance/hashChainPromotionLedger.ts';
import { ReceiptAssembler } from '../../../../src/kernel/bootstrap/attestKernelReceipts/receiptAssembler.ts';
import { TestX509, type TestCert } from '../../../unit/rfc3161CertificateFixture.ts';
import { TestDer } from '../../../unit/rfc3161Fixture.ts';
import type { ProvenanceCertificate } from '../../../../src/kernel/governance/provenanceIssuer.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

/** 时间戳 EKU（id-kp-timeStamping）。 */
const EKU_TIME_STAMPING = '1.3.6.1.5.5.7.3.8';
/** 扩展 OID。 */
const OID_KEY_USAGE = '2.5.29.15';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';

/** 临时目录（统一前缀）。 */
const withTemp = (run: (dir: string) => Promise<void> | void): Promise<void> | void => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-trust-'));
  const done = (): void => rmSync(dir, { recursive: true, force: true });
  try {
    const result = run(dir);
    if (result instanceof Promise) return result.finally(done);
    done();
    return undefined;
  } catch (error) {
    done();
    throw error;
  }
};

/** 手写一条扩展（TestX509 的 extension 工厂是私有的，这里用 TestDer 重写同一编码）。 */
const extensionOf = (oid: string, critical: boolean, value: Buffer): Buffer =>
  TestDer.sequence(
    TestDer.oid(oid),
    ...(critical ? [TestDer.tlv(0x01, Buffer.from([0xff]))] : []),
    TestDer.octetString(value),
  );

/** 由给定根签发的合规 TSA 叶子（扩展可替换）。 */
const leafOf = (
  root: TestCert,
  extensions: readonly Buffer[] = [
    TestX509.extensionEku([EKU_TIME_STAMPING], true),
    TestX509.extensionKeyUsage({ digitalSignature: true }, true),
  ],
): TestCert => TestX509.issued({ commonName: 'AttestKernel Test TSA', extensions }, root);

/** 根 CA。 */
const rootCa = (): TestCert =>
  TestX509.selfSigned({ commonName: 'AttestKernel Test Root CA', extensions: [TestX509.extensionCa(true)] });

/** 校验时刻（落在夹具默认有效期内：2025–2035）。 */
const AT = new Date('2026-11-08T12:00:00Z');

test('Rfc3161CertificateChain：合规叶子 + 固定根 ⇒ 通过并给出证书/指纹/depth', () => {
  const root = rootCa();
  const leaf = leafOf(root);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, true, verdict.detail);
  assert.equal(verdict.depth, 2);
  assert.ok(verdict.leafFingerprint?.includes(':'));
  assert.ok(verdict.rootFingerprint?.includes(':'));
  assert.ok(verdict.leafCertificatePem?.includes('BEGIN CERTIFICATE'));
});

test('Rfc3161CertificateChain：中间链 ⇒ depth 3 且带 issuerCertificatePem', () => {
  const root = rootCa();
  const intermediate = TestX509.issued(
    { commonName: 'AttestKernel Intermediate CA', extensions: [TestX509.extensionCa(true)] },
    root,
  );
  const leaf = leafOf(intermediate);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [intermediate.pem], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, true, verdict.detail);
  assert.equal(verdict.depth, 3);
  assert.ok(verdict.issuerCertificatePem?.includes('BEGIN CERTIFICATE'));
});

test('Rfc3161CertificateChain：genTime 不可解析 / 信任根为空 / PEM 空 ⇒ 结构化拒绝', () => {
  const root = rootCa();
  const leaf = leafOf(root);
  const input = { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] };
  const badTime = Rfc3161CertificateChain.validate(input, new Date('not-a-date'), undefined);
  assert.equal(badTime.ok, false);
  assert.match(badTime.detail ?? '', /genTime/u);
  const noRoot = Rfc3161CertificateChain.validate(
    { ...input, trustedRoots: [] },
    AT,
    undefined,
  );
  assert.equal(noRoot.ok, false);
  assert.match(noRoot.detail ?? '', /trustedRoots/u);
  const emptyPem = Rfc3161CertificateChain.validate(
    { ...input, certificatePem: '   ' },
    AT,
    undefined,
  );
  assert.equal(emptyPem.ok, false);
  assert.match(emptyPem.detail ?? '', /无法解析|为空/u);
});

test('Rfc3161CertificateChain：链未终止于固定根 ⇒ 断开（不因自签根放行）', () => {
  const root = rootCa();
  const other = rootCa();
  const leaf = leafOf(root);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [other.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail ?? '', /断开|信任根/u);
});

test('Rfc3161CertificateChain：17 级链超过上限 ⇒ 拒绝（防构造超长链放大）', () => {
  const root = rootCa();
  let current = root;
  const chainPem: string[] = [];
  for (let level = 0; level < 17; level += 1) {
    const next = TestX509.issued(
      { commonName: `AttestKernel Deep CA ${String(level)}`, extensions: [TestX509.extensionCa(true)] },
      current,
    );
    chainPem.push(next.pem);
    current = next;
  }
  const leaf = leafOf(current);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem, trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail ?? '', /层|信任根/u);
});

test('Rfc3161CertificateChain：叶子完全没有扩展 ⇒ 缺 EKU 拒绝（扩展包装缺位分支）', () => {
  const root = rootCa();
  const leaf = leafOf(root, []);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail ?? '', /timeStamping/u);
});

test('Rfc3161CertificateChain：证书已过期 ⇒ 按 genTime 时刻拒绝', () => {
  const root = rootCa();
  const leaf = leafOf(root);
  const expired = TestX509.issued(
    {
      commonName: 'AttestKernel Test TSA exp',
      notBefore: '200101000000Z',
      notAfter: '200201000000Z',
      extensions: [
        TestX509.extensionEku([EKU_TIME_STAMPING], true),
        TestX509.extensionKeyUsage({ digitalSignature: true }, true),
      ],
    },
    root,
  );
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, true, verdict.detail);
  const expiredVerdict = Rfc3161CertificateChain.validate(
    { certificatePem: expired.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(expiredVerdict.ok, false);
  assert.match(expiredVerdict.detail ?? '', /无效|validTo/u);
});

test('Rfc3161CertificateChain：证书有效期文本不可解析 ⇒ 结构化拒绝（解析失败则退化为证书无法解析）', () => {
  const root = rootCa();
  const weird = TestX509.issued(
    {
      commonName: 'AttestKernel Test TSA bad-time',
      notBefore: 'XXXXXXXXXXXXZ',
      notAfter: 'YYYYYYYYYYYYZ',
      extensions: [
        TestX509.extensionEku([EKU_TIME_STAMPING], true),
        TestX509.extensionKeyUsage({ digitalSignature: true }, true),
      ],
    },
    root,
  );
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: weird.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail ?? '', /无法解析|有效期/u);
});

/** 把证书外层签名算法 OID 换成未知值（TBS 内的不动），用于触发 verify() 抛错路径。 */
const withUnknownSignatureAlgorithm = (certificate: TestCert): string => {
  const der = Buffer.from(certificate.der);
  const rsaSha256 = Buffer.from('06092a864886f70d01010b', 'hex');
  const last = der.lastIndexOf(rsaSha256);
  if (last < 0) return certificate.pem;
  const tampered = Buffer.from(der);
  tampered[last + rsaSha256.length - 1] = 0x63;
  const pem = `-----BEGIN CERTIFICATE-----\n${tampered
    .toString('base64')
    .match(/.{1,64}/gu)!
    .join('\n')}\n-----END CERTIFICATE-----\n`;
  return pem;
};

test('Rfc3161CertificateChain：叶子签名算法未知 ⇒ verify() 抛错被吞为「链断开」（不向外抛）', () => {
  const root = rootCa();
  const leaf = leafOf(root);
  const tamperedPem = withUnknownSignatureAlgorithm(leaf);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: tamperedPem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, false);
  assert.equal(typeof verdict.detail, 'string');
});

test('Rfc3161CertificateChain：keyUsage 不是 BIT STRING / 内容不足 ⇒ 结构化拒绝（不抛裸 DerError）', () => {
  const root = rootCa();
  const malformed = extensionOf(OID_KEY_USAGE, true, TestDer.octetString(Buffer.from([0x80])));
  const leaf = leafOf(root, [TestX509.extensionEku([EKU_TIME_STAMPING], true), malformed]);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail ?? '', /keyUsage/u);

  const short = extensionOf(OID_KEY_USAGE, true, TestDer.tlv(0x03, Buffer.from([0x00])));
  const shortLeaf = leafOf(root, [TestX509.extensionEku([EKU_TIME_STAMPING], true), short]);
  const shortVerdict = Rfc3161CertificateChain.validate(
    { certificatePem: shortLeaf.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(shortVerdict.ok, false);
  assert.match(shortVerdict.detail ?? '', /keyUsage/u);
});

test('Rfc3161CertificateChain：basicConstraints 空序列 / 构造型 BOOLEAN ⇒ 按非 CA / 结构畸形处理', () => {
  const root = rootCa();
  const emptyBasic = extensionOf(OID_BASIC_CONSTRAINTS, true, TestDer.sequence());
  const leaf = leafOf(root, [
    TestX509.extensionEku([EKU_TIME_STAMPING], true),
    TestX509.extensionKeyUsage({ digitalSignature: true }, true),
    emptyBasic,
  ]);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, true, verdict.detail);

  const constructed = extensionOf(
    OID_BASIC_CONSTRAINTS,
    true,
    TestDer.sequence(TestDer.tlv(0x21, Buffer.from([0xff]))),
  );
  const badLeaf = leafOf(root, [
    TestX509.extensionEku([EKU_TIME_STAMPING], true),
    TestX509.extensionKeyUsage({ digitalSignature: true }, true),
    constructed,
  ]);
  const bad = Rfc3161CertificateChain.validate(
    { certificatePem: badLeaf.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(bad.ok, false);
  assert.match(bad.detail ?? '', /basicConstraints|扩展/u);
});

test('Rfc3161CertificateChain：EKU 缺失 / 非 critical / 缺 keyUsage / 是 CA / policy 不符 ⇒ 各拒绝', () => {
  const root = rootCa();
  const cases: readonly { readonly extensions: readonly Buffer[]; readonly pattern: RegExp }[] = [
    {
      extensions: [TestX509.extensionEku(['1.3.6.1.5.5.7.3.1'], true), TestX509.extensionKeyUsage({ digitalSignature: true }, true)],
      pattern: /timeStamping/u,
    },
    {
      extensions: [TestX509.extensionEku([EKU_TIME_STAMPING], false), TestX509.extensionKeyUsage({ digitalSignature: true }, true)],
      pattern: /critical/u,
    },
    {
      extensions: [TestX509.extensionEku([EKU_TIME_STAMPING], true)],
      pattern: /keyUsage/u,
    },
    {
      extensions: [TestX509.extensionCa(true), TestX509.extensionEku([EKU_TIME_STAMPING], true), TestX509.extensionKeyUsage({ digitalSignature: true }, true)],
      pattern: /CA/u,
    },
  ];
  for (const item of cases) {
    const leaf = leafOf(root, item.extensions);
    const verdict = Rfc3161CertificateChain.validate(
      { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
      AT,
      undefined,
    );
    assert.equal(verdict.ok, false);
    assert.match(verdict.detail ?? '', item.pattern);
  }
  const leaf = leafOf(root);
  const policy = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem], policies: ['1.2.3.4'] },
    AT,
    '9.9.9',
  );
  assert.equal(policy.ok, false);
  assert.match(policy.detail ?? '', /policy/u);
});

test('Rfc3161CertificateChain：keyUsage 未置 digitalSignature / nonRepudiation ⇒ 拒绝', () => {
  const root = rootCa();
  const leaf = leafOf(root, [
    TestX509.extensionEku([EKU_TIME_STAMPING], true),
    TestX509.extensionKeyUsage({ keyCertSign: true }, true),
  ]);
  const verdict = Rfc3161CertificateChain.validate(
    { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
    AT,
    undefined,
  );
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail ?? '', /digitalSignature|nonRepudiation/u);
});

/** 构造一条最小会话事件。 */
const eventOf = (type: SessionEvent['type'], payload: unknown, timestamp = '2026-11-08T12:00:00.000Z'): SessionEvent =>
  ({ type, timestamp, sessionId: 'sess-aa', payload } as unknown as SessionEvent);

test('AatExporter：未知 audit kind ⇒ 穷尽检查抛机读错误', () => {
  const event = eventOf('audit', { record: { kind: 'mystery-kind' } });
  assert.throws(() => AatExporter.build([event]), /AAT_AUDIT_KIND_UNMAPPED/u);
});

test('AatExporter：session_meta 缺 manifest / 缺字段 ⇒ 缺省空串；toolHash 回退', () => {
  const noManifest = AatExporter.build([
    eventOf('session_meta', { workspace: 42, model: null }),
  ]);
  assert.equal(noManifest.records[0]?.actionDetail['config_hash'], '');
  const toolHashOnly = AatExporter.build([
    eventOf('session_meta', { workspace: 'ws', model: 'm', manifest: { toolHash: 'th' } }),
  ]);
  assert.equal(toolHashOnly.records[0]?.actionDetail['config_hash'], 'th');
});

test('AatExporter：rollback / question 的缺省载荷 ⇒ 空串与 false（不抛）', () => {
  const result = AatExporter.build([
    eventOf('rollback', { ok: false }),
    eventOf('question', {}),
  ]);
  const rollback = result.records.find((record) => record.actionDetail['event'] === 'rollback');
  assert.equal(rollback?.actionDetail['call_id'], '');
  assert.equal(rollback?.actionDetail['note'], '');
  assert.equal(rollback?.outcome, 'failure');
  const question = result.records.find((record) => record.actionDetail['event'] === 'question');
  assert.equal(question?.actionDetail['questions'], null);
});

test('AatExporter：approval/delegation/tool 的缺省与未知 callId 分支', () => {
  const approval: SessionEvent = eventOf('audit', {
    record: {
      kind: 'approval',
      at: '2026-11-08T12:00:00.000Z',
      approvalId: 'ap',
      decisionId: 'dec',
      requestDigest: 'd',
      phase: 'answer',
      result: 'pending',
    },
  });
  const delegation: SessionEvent = eventOf('audit', {
    record: {
      kind: 'delegation',
      at: '2026-11-08T12:00:00.000Z',
      delegationId: 'del',
      parentAgentId: 'a',
      childAgentId: 'b',
      scopeDigest: 's',
    },
  });
  const toolCall = eventOf('tool_call', { callId: 7, name: null, args: undefined });
  const toolResult = eventOf('tool_result', { callId: 9, ok: 'yes' });
  const orphanResult = eventOf('tool_result', { callId: 'orphan', ok: true });
  const records = AatExporter.build([approval, delegation, toolCall, toolResult, orphanResult]).records;
  const escalation = records.find((record) => record.actionDetail['approval_id'] === 'ap');
  assert.equal(escalation?.outcome, 'escalated');
  assert.equal(escalation?.actionDetail['by'], undefined);
  const delegationRecord = records.find((record) => record.actionDetail['delegation_id'] === 'del');
  assert.equal(delegationRecord?.actionDetail['expires_at'], undefined);
  const response = records.find((record) => record.actionDetail['parent_call_id'] === 'orphan');
  assert.equal(response?.actionDetail['tool_name'], 'unknown');
  assert.equal(response?.outcome, 'success');
  const nonStringResult = records.find((record) => record.actionDetail['parent_call_id'] === '');
  assert.equal(nonStringResult?.outcome, 'failure');
});

test('AatExporter：decision 的 no_rule / deny / 其它 + failClosed 结果映射', () => {
  const base = {
    kind: 'decision',
    at: '2026-11-08T12:00:00.000Z',
    decisionId: 'dec',
    toolCallId: 'call',
    toolName: 'shell',
    requestDigest: 'd',
    policySnapshotHash: 'p',
    evaluatorId: 'gate',
  };
  const noRuleAllow = AatExporter.build([
    eventOf('audit', { record: { ...base, result: 'no_rule', defaultApplied: 'allow', failClosed: false } }),
  ]).records.find((record) => record.actionType === 'decision');
  assert.equal(noRuleAllow?.outcome, 'success');
  const noRuleDeny = AatExporter.build([
    eventOf('audit', { record: { ...base, result: 'no_rule', defaultApplied: 'deny', failClosed: false } }),
  ]).records.find((record) => record.actionType === 'decision');
  assert.equal(noRuleDeny?.outcome, 'denied');
  const deny = AatExporter.build([
    eventOf('audit', { record: { ...base, result: 'deny', defaultApplied: 'deny', failClosed: true } }),
  ]).records.find((record) => record.actionType === 'decision');
  assert.equal(deny?.outcome, 'denied');
  const fallback = AatExporter.build([
    eventOf('audit', { record: { ...base, result: 'other', defaultApplied: 'allow', failClosed: false } }),
  ]).records.find((record) => record.actionType === 'decision');
  assert.equal(fallback?.outcome, 'success');
  const failClosed = AatExporter.build([
    eventOf('audit', { record: { ...base, result: 'other', defaultApplied: 'allow', failClosed: true } }),
  ]).records.find((record) => record.actionType === 'decision');
  assert.equal(failClosed?.outcome, 'denied');
});

test('AatExporter：options 缺省（agentId/agentVersion/trustLevel/idFactory）走默认值', () => {
  const result = AatExporter.build([eventOf('tool_call', { callId: 'c', name: 'shell', args: {} })]);
  assert.equal(result.records[0]?.agentId, 'urn:agent:attestkern');
  assert.equal(result.records[0]?.trustLevel, 'L0');
  assert.ok((result.records[0]?.recordId.length ?? 0) > 0);
});

/** 造一份真实台账（快照 + 两次晋升）。 */
const ledgerOf = (dir: string): HashChainPromotionLedger => {
  const ledger = new HashChainPromotionLedger({ dir, now: () => '2026-11-08T12:00:00.000Z' });
  ledger.snapshotBefore([{ name: 'a', description: 'a', instructions: 'a' }]);
  ledger.append({ name: 'b', source: 'twist:a+a' });
  return ledger;
};

test('ProvenanceIssuer：晋升条目之前没有快照 ⇒ 裁决记录写明「无前置快照锚点」', async () => {
  await withTemp((dir) => {
    const ledger = new HashChainPromotionLedger({ dir, now: () => '2026-11-08T12:00:00.000Z' });
    ledger.append({ name: 'solo', source: 'pack:demo' });
    const certificate = new ProvenanceIssuer(ledger).build({
      packName: 'pack-aa',
      issuedAt: '2026-11-08T12:00:00.000Z',
      assets: [{ name: 'solo' }],
    });
    const asset = certificate.assets[0];
    assert.equal(asset?.origin, 'ledger-promotion');
    assert.ok((asset?.verdicts ?? []).some((line) => line.includes('无前置快照锚点')));
  });
});

test('ProvenanceIssuer：全部资产 unproven ⇒ 锚点取创世值；canonical 的 null 缺省稳定', () => {
  const ledger = ledgerOf(mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-prov-')));
  const certificate = new ProvenanceIssuer(ledger).build({
    packName: 'pack-aa',
    issuedAt: '2026-11-08T12:00:00.000Z',
    assets: [{ name: 'ghost' }],
  });
  assert.equal(certificate.chain.coverageAnchor, '0'.repeat(64));
  const canonical = ProvenanceIssuer.canonical(certificate);
  assert.ok(canonical.includes('"source":null'));
  assert.ok(canonical.includes('"failureSignature":null'));
  assert.ok(canonical.includes('"unprovenReason":null') || canonical.includes('unprovenReason'));
});

test('ProvenanceIssuer：标为已证但缺证据载荷 ⇒ evidence-missing（不可重算）', () => {
  const certificate = {
    version: 1,
    pack: { name: 'pack-aa', issuedAt: '2026-11-08T12:00:00.000Z' },
    chain: { verified: true, entries: 1, coverageAnchor: '0'.repeat(64) },
    assets: [{ name: 'liar', origin: 'ledger-promotion', verdicts: [] }],
  } as unknown as ProvenanceCertificate;
  const verdict = ProvenanceIssuer.verify(certificate);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.codes.includes('evidence-missing'));
});

test('ProvenanceIssuer：链断（无 brokenAt/reason）⇒ chain-broken 且缺失字段用占位符', () => {
  const certificate = {
    version: 1,
    pack: { name: 'pack-aa', issuedAt: '2026-11-08T12:00:00.000Z' },
    chain: { verified: false, entries: 0, coverageAnchor: '0'.repeat(64) },
    assets: [],
  } as unknown as ProvenanceCertificate;
  let observed: string | undefined;
  const verdict = ProvenanceIssuer.verify(certificate, {
    observer: (event) => {
      observed = event;
    },
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.codes.includes('chain-broken'));
  assert.equal(observed, 'provenance.verify.failed');
  const withFields = {
    ...certificate,
    chain: { verified: false, entries: 0, coverageAnchor: '0'.repeat(64), brokenAt: 3, reason: '断在 3' },
  } as unknown as ProvenanceCertificate;
  const detail = ProvenanceIssuer.verify(withFields).problems[0] ?? '';
  assert.match(detail, /seq=3/u);
  assert.match(detail, /断在 3/u);
});

test('ProvenanceIssuer：畸形证书 ⇒ malformed-certificate（不抛 TypeError），observer 拿到占位包名', () => {
  let pack: unknown;
  const verdict = ProvenanceIssuer.verify({} as unknown as ProvenanceCertificate, {
    observer: (_event, fields) => {
      pack = fields['pack'];
    },
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.codes.includes('malformed-certificate'));
  assert.equal(pack, '(malformed)');
});

test('ProvenanceIssuer：pack 不是对象 / name 不是字符串 ⇒ 事件包名占位 (malformed)', () => {
  const base = {
    version: 1,
    chain: { verified: true, entries: 0, coverageAnchor: '0'.repeat(64) },
    assets: [],
  };
  const nonObjectPack = ProvenanceIssuer.verify({ ...base, pack: 42 } as unknown as ProvenanceCertificate);
  assert.ok(nonObjectPack.codes.includes('malformed-certificate'));
  const badName = ProvenanceIssuer.verify({
    ...base,
    pack: { name: 7, issuedAt: 'x' },
  } as unknown as ProvenanceCertificate);
  assert.ok(badName.codes.includes('malformed-certificate'));
});

test('ProvenanceIssuer：canonical 对缺省字段写 null；快照条目无 skills ⇒ 记 0 技能', () => {
  const fakeLedger = {
    verify: () => ({ ok: true, count: 2 }),
    list: () => [
      { seq: 1, ts: 't0', action: 'snapshot', prev: '0'.repeat(64), hash: 'h1' },
      { seq: 2, ts: 't1', action: 'promote', promoted: { name: 'x', source: 's' }, prev: 'h1', hash: 'h2' },
    ],
  };
  const certificate = new ProvenanceIssuer(fakeLedger as never).build({
    packName: 'pack-aa',
    issuedAt: '2026-11-08T12:00:00.000Z',
    assets: [{ name: 'x' }],
  });
  assert.ok((certificate.assets[0]?.verdicts ?? []).some((line) => line.includes('0 技能')));
  const canonical = ProvenanceIssuer.canonical(certificate);
  assert.ok(canonical.includes('"skills":null'), 'promote 条目没有 skills 时必须写 null');
  assert.ok(canonical.includes('"rollbackTo":null'));
});

test('ReceiptAssembler：已签名存档 + sign:false ⇒ 拒绝静默降级', async () => {
  await withTemp(async (dir) => {
    const built = await new ReceiptAssembler().build({ persist: true, issuerId: 'cov-aa' }, dir);
    built.recorder.observe(eventOf('tool_call', { callId: 'c1', name: 'shell', args: { command: 'echo' } }));
    built.recorder.observe(eventOf('tool_result', { callId: 'c1', ok: true, output: 'ok' }));
    await built.recorder.flush();
    assert.ok(built.handle.pack().receipts.length >= 1);
    const rejectHistory = new ReceiptAssembler(undefined, undefined, {
      verifyFile: (path, issuerId, trust) => {
        assert.equal(path, built.handle.receiptsPath);
        assert.equal(issuerId, 'cov-aa');
        assert.deepEqual(trust, built.handle.trustStore());
        throw new RangeError('复核器拒绝历史链');
      },
    });
    await assert.rejects(() => rejectHistory.build({ persist: true, issuerId: 'cov-aa' }, dir), /复核器拒绝历史链/u);
    await assert.rejects(
      () => new ReceiptAssembler().build({ persist: true, sign: false, issuerId: 'cov-aa' }, dir),
      /已签名链上追加未签名回执|签名回执/u,
    );
  });
});

test('ReceiptAssembler：内存未签名 ⇒ exportBundle 不产 summary（如实无签名）', async () => {
  const built = await new ReceiptAssembler().build({ sign: false }, 'ignored-workspace');
  assert.equal(built.handle.signed, false);
  const bundle = await built.handle.exportBundle(join(tmpdir(), 'attestkern-cov-aa-bundle'));
  assert.equal(bundle.summaryPath, undefined);
  assert.ok(bundle.packPath.endsWith('pack.json'));
});

test('ReceiptAssembler：sign=false 与 signer / certificates 互斥 ⇒ 抛可读错误', async () => {
  await assert.rejects(
    () => new ReceiptAssembler().build({ sign: false, signer: {} as never }, 'ignored'),
    /互斥/u,
  );
  await assert.rejects(
    () => new ReceiptAssembler().build({ sign: false, certificates: true }, 'ignored'),
    /互斥/u,
  );
});

test('ReceiptAssembler：证书目录三种口径（true / 字符串 / persist 旁）', async () => {
  await withTemp(async (dir) => {
    const beside = await new ReceiptAssembler().build({ persist: true, certificates: true, issuerId: 'cov-aa' }, dir);
    assert.ok(beside.certificatesDir?.endsWith('certificates'));
    const explicit = await new ReceiptAssembler().build(
      { certificates: join(dir, 'explicit-certs'), persist: false },
      dir,
    );
    assert.equal(explicit.certificatesDir, join(dir, 'explicit-certs'));
    const workspaceDefault = await new ReceiptAssembler().build({ certificates: true }, dir);
    assert.ok(workspaceDefault.certificatesDir?.includes('.attestkern'));
  });
});

test('ReceiptAssembler：resolveOptions 的 false / undefined / true / 对象四态', () => {
  assert.equal(ReceiptAssembler.resolveOptions(false), undefined);
  assert.deepEqual(ReceiptAssembler.resolveOptions(undefined), {});
  assert.deepEqual(ReceiptAssembler.resolveOptions(true), {});
  assert.deepEqual(ReceiptAssembler.resolveOptions({ issuerId: 'x' }), { issuerId: 'x' });
});
