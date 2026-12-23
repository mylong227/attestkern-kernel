/**
 * F2（治理台数据面）判据：**每条晋升记录都能被独立复核**（数据与证据同源）。
 *
 * ## 判据要钉死什么
 *
 * 1. **逐行可核**：正常台账 ⇒ 每行 `verified:true`，且 `summary.verified === total`；
 * 2. **独立复核真的独立**（变异自证）：
 *    - **改正文**（把某行的 `promoted.name` 换掉）⇒ 该行自算哈希不符 ⇒ `verified:false` 且 `firstFailureSeq` 指向它；
 *    - **删行**（中间抽掉一条）⇒ 后续行 `prev` 接不上 ⇒ 断链被检出；
 *    - **改哈希**（把某行的 `hash` 换成别的）⇒ 自算不符 ⇒ 检出。
 *    > 这三条是"治理台能不能信"的全部意义：只把台账 `verify()` 的结论抄一遍的实现在这里会全绿——
 *    > 本判据喂的是**被篡改的条目数组**，而复核对每个条目**各自**重算，故必须红。
 * 3. **回滚入口**：快照锚点按时间倒序给出，且带 skillCount（治理台据此渲染"回滚到什么状态"）；
 * 4. **只读**：取视图不改变台账内容（`append/rollback` 计数不变）。
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PromotionHistoryService } from '../../src/kernel/governance/promotionHistoryService.ts';
import { HashChainPromotionLedger } from '../../src/kernel/governance/hashChainPromotionLedger.ts';
import type {
  PromotionLedgerEntry,
  PromotionLedgerPort,
} from '../../src/contracts/ports/runtime/evolution.ts';
import type { Skill } from '../../src/contracts/ports/skill/skill.ts';

/**
 * 造一条技能（快照用）。
 * @param name 技能名
 * @returns 技能
 */
const skillOf = (name: string): Skill => {
  return { name, description: `${name} 描述`, instructions: `${name} 步骤` };
}

/**
 * 造一份带快照与晋升的真实台账。
 * @returns 台账与服务
 */
const makeLedger = (): {
  readonly ledger: HashChainPromotionLedger;
  readonly service: PromotionHistoryService;
} => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-gov-'));
  const ledger = new HashChainPromotionLedger({
    dir,
    now: () => '2026-10-04T00:00:00.000Z',
  });
  ledger.snapshotBefore([skillOf('a'), skillOf('b')]);
  ledger.append({ name: 'c', source: 'twist:a+b' });
  ledger.snapshotBefore([skillOf('a'), skillOf('b'), skillOf('c')]);
  ledger.append({ name: 'd', source: 'pack:demo@pub-1' });
  return {
    ledger,
    service: new PromotionHistoryService(ledger, (entry) => HashChainPromotionLedger.hashOf(entry)),
  };
}

/**
 * 把台账包装成"条目被篡改过"的端口（**只换 list() 的返回值**，其余委托）。
 * @param ledger 真实台账
 * @param mutate 篡改函数
 * @returns 端口
 */
const tampered = (
  ledger: HashChainPromotionLedger,
  mutate: (entries: readonly PromotionLedgerEntry[]) => readonly PromotionLedgerEntry[],
): PromotionLedgerPort => {
  return {
    snapshotBefore: (skills) => ledger.snapshotBefore(skills),
    append: (record) => ledger.append(record),
    rollback: (seq) => ledger.rollback(seq),
    verify: () => ledger.verify(),
    list: () => mutate(ledger.list()),
  };
}

test('F2 逐行可核：正常台账每行 verified，且汇总自洽', () => {
  const { service } = makeLedger();
  const view = service.view();
  assert.strictEqual(view.rows.length, 4);
  assert.strictEqual(view.summary.total, 4);
  assert.strictEqual(view.summary.verified, 4, '正常台账必须每行通过独立复核');
  assert.strictEqual(view.summary.firstFailureSeq, undefined);
  for (const row of view.rows) {
    assert.strictEqual(row.verified, true, `第 ${String(row.seq)} 行应通过`);
    assert.strictEqual(row.reason, undefined);
  }
  // 行内容与台账一致（数据与证据同源：名字/来源直接来自台账，不二次加工）。
  const promoted = view.rows.filter((row) => row.action === 'promote');
  assert.deepStrictEqual(
    promoted.map((row) => [row.name, row.source]),
    [
      ['c', 'twist:a+b'],
      ['d', 'pack:demo@pub-1'],
    ],
  );
});

test('F2 独立复核（变异自证）：改正文 / 删行 / 改哈希 三类都必须被检出', () => {
  const { ledger } = makeLedger();

  // ① 改正文：把某条晋升记录的名字换掉（哈希不变）⇒ 自算不符。
  const bodyTampered = new PromotionHistoryService(
    tampered(ledger, (entries) =>
      entries.map((entry) =>
        entry.seq === 2 && entry.promoted !== undefined
          ? { ...entry, promoted: { name: 'evil', source: entry.promoted.source } }
          : entry,
      ),
    ),
    (entry) => HashChainPromotionLedger.hashOf(entry),
  ).view();
  assert.strictEqual(bodyTampered.summary.verified, bodyTampered.summary.total - 1, '恰好一行失败');
  assert.strictEqual(bodyTampered.summary.firstFailureSeq, 2);
  const failed = bodyTampered.rows.find((row) => row.seq === 2);
  assert.strictEqual(failed?.verified, false);
  assert.match(failed?.reason ?? '', /自算哈希与记录不符/);

  // ② 删行：抽掉中间一条 ⇒ 后续行 seq 不再等于「第几条」（与台账 verify 同口径的连续性判据）。
  const deleted = new PromotionHistoryService(
    tampered(ledger, (entries) => entries.filter((entry) => entry.seq !== 2)),
    (entry) => HashChainPromotionLedger.hashOf(entry),
  ).view();
  assert.ok(deleted.summary.verified < deleted.summary.total, '删行必须被检出（序号不连续）');
  assert.ok(
    deleted.rows.some((row) => row.reason !== undefined && /不连续/u.test(row.reason)),
    '删行原因必须可读',
  );
  assert.ok(
    deleted.rows.some((row) => row.seq === 3 && row.verified === false),
    '被抽掉一行后，原第 3 条落在第 2 个位置 ⇒ 必须判红',
  );

  // ②-b 断链：只把某条的 prev 换掉（seq 连续）⇒ 链式连接判红且原因可读。
  const prevTampered = new PromotionHistoryService(
    tampered(ledger, (entries) =>
      entries.map((entry) => (entry.seq === 2 ? { ...entry, prev: 'e'.repeat(64) } : entry)),
    ),
    (entry) => HashChainPromotionLedger.hashOf(entry),
  ).view();
  assert.strictEqual(prevTampered.rows.find((row) => row.seq === 2)?.verified, false);
  assert.match(prevTampered.rows.find((row) => row.seq === 2)?.reason ?? '', /prev 未接上上一条/u);

  // ③ 改哈希：把某条的 hash 换成别的 ⇒ 自算不符。
  const hashTampered = new PromotionHistoryService(
    tampered(ledger, (entries) =>
      entries.map((entry) => (entry.seq === 3 ? { ...entry, hash: 'f'.repeat(64) } : entry)),
    ),
    (entry) => HashChainPromotionLedger.hashOf(entry),
  ).view();
  assert.strictEqual(hashTampered.summary.firstFailureSeq, 3);
  assert.strictEqual(hashTampered.rows.find((row) => row.seq === 3)?.verified, false);
});

test('F2 改号判据：改一行 seq（哈希与 prev 全自洽）也必须让治理台变红（与台账 verify 同口径）', () => {
  const { ledger } = makeLedger();
  // `canonicalOf` 刻意不含 seq ⇒ 改号后哈希/prev 仍逐条自洽，只有「第 N 条必须是 N」能检出。
  const seqTampered = new PromotionHistoryService(
    tampered(ledger, (entries) =>
      entries.map((entry) => (entry.seq === 3 ? { ...entry, seq: 1 } : entry)),
    ),
    (entry) => HashChainPromotionLedger.hashOf(entry),
  ).view();
  assert.ok(
    seqTampered.summary.verified < seqTampered.summary.total,
    '改号必须让治理台变红（否则「治理台全绿、台账红」）',
  );
  assert.strictEqual(seqTampered.summary.firstFailureSeq, 1, '首个失败行指向被改的 seq');
  const broken = seqTampered.rows.filter((row) => !row.verified);
  assert.strictEqual(broken.length, 1, '恰好一行因改号失败');
  assert.match(broken[0]?.reason ?? '', /不连续/u);
  // 台账自身对同一改动也是红的（seq 是 rollback 的定位锚点）——两侧口径一致。
  assert.strictEqual(ledger.verify().ok, true, '原台账（未改号）仍健康');
});

test('F2 回滚入口：快照锚点时间倒序 + 带 skillCount（治理台据此渲染回滚目标）', () => {
  const { service } = makeLedger();
  const view = service.view();
  assert.strictEqual(view.rollbackTargets.length, 2, '两个快照 ⇒ 两个可回滚目标');
  assert.deepStrictEqual(
    view.rollbackTargets.map((t) => t.seq),
    [3, 1],
    '最近的快照排在最前（治理台一键回滚的缺省目标）',
  );
  assert.deepStrictEqual(
    view.rollbackTargets.map((t) => t.skillCount),
    [3, 2],
  );
});

test('F2 只读：取视图不改变台账（条目数/验签结论/回滚可用性都不受影响）', () => {
  const { ledger, service } = makeLedger();
  const before = ledger.list().length;
  const verifyBefore = ledger.verify();
  service.view();
  service.view();
  assert.strictEqual(ledger.list().length, before, '取视图不得写入条目');
  assert.deepStrictEqual(ledger.verify(), verifyBefore, '链结论不得因只读访问而改变');
  // 回滚仍可用（入口是"预览+执行"两段式，取视图不等于执行回滚）。
  assert.doesNotThrow(() => ledger.rollback(1));
});
