/**
 * 可靠性回执：pass@k / pass^k / tokensPerSolved + 注入/记忆/失败分类，签名可离线复核。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ReliabilityReports } from '../../src/eval.ts';
import { JoseReceiptSigner } from '../../src/receipts.ts';

const runs = [
  { ok: true, tokens: 100, wallMs: 10 },
  { ok: true, tokens: 200, wallMs: 20 },
  { ok: false, tokens: 300, wallMs: 30 },
];

test('ReliabilityReports：pass@k / pass^k / 成本与子报告如实汇总', () => {
  const report = ReliabilityReports.build(
    {
      runs,
      injection: { recall: 0.9, falsePositiveRate: 0.05, sampleSize: 40 },
      memory: { recallAtK: 0.8, mrr: 0.7, sampleSize: 20 },
      failureTaxonomy: { assertion: 1 },
    },
    new Date('2026-11-09T00:00:00.000Z'),
  );
  assert.equal(report.sampleSize, 3);
  assert.equal(report.passAt1, 2 / 3);
  assert.equal(report.passAtK, true);
  assert.equal(report.passAllK, false);
  assert.equal(report.tokens, 600);
  assert.equal(report.tokensPerSolved, 300);
  assert.equal(report.injection?.recall, 0.9);
  assert.equal(report.memory?.mrr, 0.7);
  assert.deepEqual(report.failureTaxonomy, { assertion: 1 });
  assert.match(ReliabilityReports.digest(report), /^[0-9a-f]{64}$/u);
});

test('ReliabilityReports：签名可验、篡改/缺信任根如实标记', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'kid-eval' });
  const trustStore = { 'kid-eval': signer.publicSpki() };
  const report = ReliabilityReports.build({ runs }, new Date('2026-11-09T00:00:00.000Z'));
  const signed = await ReliabilityReports.sign(report, signer);
  assert.equal(ReliabilityReports.verify(signed, trustStore).ok, true);

  const tampered = {
    ...signed,
    report: { ...signed.report, passAt1: 1 },
  };
  const tamperedVerdict = ReliabilityReports.verify(tampered, trustStore);
  assert.equal(tamperedVerdict.ok, false);
  assert.ok(
    !tamperedVerdict.ok && tamperedVerdict.code === 'SIGNATURE_INVALID',
    JSON.stringify(tamperedVerdict),
  );

  const unproven = ReliabilityReports.verify(signed, undefined);
  assert.equal(unproven.ok, false);
  assert.ok(!unproven.ok && unproven.code === 'UNPROVEN_ORIGIN');
});
