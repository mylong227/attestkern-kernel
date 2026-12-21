import assert from 'node:assert/strict';
import { AuditPacks, JoseReceiptSigner, ReceiptChain } from '@attestkern/kernel/receipts';

const issuerId = 'sdk-issuer';
const now = () => '2026-12-01T00:00:00.000Z';
const signer = await JoseReceiptSigner.create({ kid: 'sdk-signer' });
const chain = new ReceiptChain({ issuerId, signer, now });
for (const [eventCount, label] of ['开始', '处理中', '完成'].entries()) {
  await chain.append({
    sessionId: 'sdk-session',
    action: { kind: 'checkpoint', label, eventCount },
  });
}

// 收证方只拿到序列化后的审计包、另行交付的签名摘要和预先登记的公钥。
const trustStore = { [signer.kid]: signer.publicSpki() };
const pack = JSON.parse(JSON.stringify({ issuerId, exportedAt: now(), receipts: chain.export() }));
const signed = JSON.parse(JSON.stringify(await chain.signSummary()));
const verified = AuditPacks.verify(pack, trustStore, signed);
assert.equal(verified.ok, true, JSON.stringify(verified.problems));
assert.deepEqual(verified.verdicts.map((entry) => entry.seq), [1, 2, 3]);
assert.ok(verified.verdicts.every((entry) => entry.chainOk && entry.signatureValid === true));

const untrusted = AuditPacks.verify(pack, undefined, signed);
assert.equal(untrusted.ok, true, '链结构完整时，仍需单独检查来源和摘要签名');
assert.equal(untrusted.signatureChecked, false);
assert.equal(untrusted.commitmentChecked, false);
assert.equal(untrusted.compliant, false);
assert.ok(untrusted.problems.some(({ code }) => code === 'UNPROVEN_ORIGIN'));

const changed = structuredClone(pack);
changed.receipts[1].payload.sessionId = 'other-session';
const broken = AuditPacks.verify(changed, trustStore, signed);
assert.equal(broken.ok, false);
assert.ok(broken.problems.some(({ code, seq }) => code === 'SIGNATURE_INVALID' && seq === 2));
assert.ok(broken.problems.some(({ code, seq }) => code === 'CHAIN_BREAK' && seq === 3));

// 缺少尾条时，其余回执仍能逐条验签，必须用独立摘要核对完整性。
const shortened = { ...pack, receipts: pack.receipts.slice(0, -1) };
const truncated = AuditPacks.verify(shortened, trustStore, signed);
assert.equal(truncated.ok, false);
assert.deepEqual(truncated.verdicts.map((entry) => entry.signatureValid), [true, true]);
assert.ok(truncated.problems.some(({ code }) => code === 'EXPECTED_MISMATCH'));

const { receiptCount, signatureChecked, commitmentChecked, compliant } = verified;
process.stdout.write(JSON.stringify({ receiptCount, signatureChecked, commitmentChecked, compliant }));
