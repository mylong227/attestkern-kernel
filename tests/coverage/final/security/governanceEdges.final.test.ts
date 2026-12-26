/**
 * 分域覆盖率收口（governance 域）：晋升史视图的「无技能快照」与系谱复核的「无 promoted 证据」。
 *
 * 两处都是**类型允许但常规流程不产出**的合法输入，必须由桩注入走到：
 * - 快照条目可以不带 `skills`（`PromotionLedgerEntry.skills` 可选）⇒ 回滚锚点技能数为 0；
 * - 外部证书的证据条目可以不带 `promoted`（`promoted` 可选）⇒ 规范化载荷该字段落 `null`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type {
  PromotionLedgerEntry,
  PromotionLedgerPort,
  PromotionLedgerVerifyReport,
  SkillRestorePlan,
} from '../../../../src/contracts/ports/runtime/evolution.ts';
import { PromotionHistoryService } from '../../../../src/kernel/governance/promotionHistoryService.ts';
import { ProvenanceIssuer } from '../../../../src/kernel/governance/provenanceIssuer.ts';
import { HashChain } from '../../../../src/kernel/receipts/hashChain.ts';

/** 台账桩：条目由用例给定，读面只回放，写面一律抛错（本用例只走只读视图）。 */
class StubLedger implements PromotionLedgerPort {
  private readonly entries: readonly PromotionLedgerEntry[];

  public constructor(entries: readonly PromotionLedgerEntry[]) {
    this.entries = entries;
  }

  public list(): readonly PromotionLedgerEntry[] {
    return this.entries;
  }

  public verify(): PromotionLedgerVerifyReport {
    return { ok: true, count: this.entries.length };
  }

  public snapshotBefore(): number {
    throw new Error('只读桩：snapshotBefore 不应被调用');
  }

  public append(): number {
    throw new Error('只读桩：append 不应被调用');
  }

  public rollback(): SkillRestorePlan {
    throw new Error('只读桩：rollback 不应被调用');
  }
}

test('晋升史视图：快照条目缺 skills 时技能数为 0，携带 skills 时按条数计', () => {
  const entries: readonly PromotionLedgerEntry[] = [
    { seq: 1, ts: 't1', action: 'snapshot', prev: HashChain.GENESIS, hash: 'h1' },
    {
      seq: 2,
      ts: 't2',
      action: 'snapshot',
      skills: [{ name: 'a', description: 'd', instructions: 'i' }, { name: 'b', description: 'd', instructions: 'i' }],
      prev: 'h1',
      hash: 'h2',
    },
    { seq: 3, ts: 't3', action: 'promote', promoted: { name: 'a', source: 'twist:a' }, prev: 'h2', hash: 'h3' },
  ];
  const view = new PromotionHistoryService(new StubLedger(entries), (entry) => entry.hash).view();
  assert.equal(view.summary.total, 3);
  assert.equal(view.summary.verified, 3);
  // 时间倒序：最近的快照在前；缺 skills 时的空窗按 0 计（不是 NaN/undefined）。
  assert.deepEqual(view.rollbackTargets, [
    { seq: 2, ts: 't2', skillCount: 2 },
    { seq: 1, ts: 't1', skillCount: 0 },
  ]);
});

test('系谱复核：外部证书的证据条目不带 promoted 时仍可规范化并如实报「公钥不可信」', () => {
  // 形状合法但语义不可信：证据条目是一条没有 promoted 的快照（类型允许，正常构建不会产出）。
  const certificate = {
    version: 1 as const,
    pack: { name: 'ext-pack', issuedAt: 't0' },
    chain: { verified: true, entries: 1, coverageAnchor: HashChain.GENESIS },
    assets: [
      {
        name: 'external',
        origin: 'ledger-promotion' as const,
        verdicts: ['v'],
        evidence: {
          hash: 'tampered',
          entry: { seq: 1, ts: 't1', action: 'snapshot' as const, prev: HashChain.GENESIS, hash: 'other' },
        },
      },
    ],
    issuer: { publicKeySsh: 'ssh-ed25519 AAAATRUSTED', signatureEd25519: 'sig' },
  };
  const verdict = ProvenanceIssuer.verify(certificate, {
    trustedPublicKeys: ['ssh-ed25519 AAAAOTHERKEY'],
  });
  assert.equal(verdict.ok, false);
  // 证据哈希对不上（重算口径用台账哈希），且公钥不在信任根内。
  assert.ok(verdict.codes.includes('hash-mismatch'));
  assert.ok(verdict.codes.includes('untrusted-issuer'));
  assert.equal(verdict.signatureChecked, false);
});
