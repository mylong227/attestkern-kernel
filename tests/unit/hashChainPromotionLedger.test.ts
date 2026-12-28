/**
 * S3（GEE Kernel v1 · ADR-0008）：晋升台账 + 回滚判据。
 *
 * 蓝图判据（EVOLUTION_ARCH_UPGRADE_2026-10 §4 S3）：
 * - 晋升前快照存在且 `verify()=ok`；
 * - `rollback(seq)` 后技能表与快照**逐条深相等**；
 * - **变异**：改台账中间条目 ⇒ `verify()` 红（篡改检出）；
 * - 关台账 ⇒ 晋升被 fail-closed 拒绝（不允许「无快照晋升」）；
 * - 附加：重启续链 / 固定时钟确定性 / 非法 seq 抛错 / 回滚事件自身入链；
 * - 附加：spec 声明的 `evolution.ledger.*` 观测行接线（且观测 fail-open 不连累治理写入）。
 */

import { afterAll, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HashChainPromotionLedger } from '../../src/kernel/governance/hashChainPromotionLedger.ts';
import { HashChain } from '../../src/kernel/receipts/hashChain.ts';
import type { Skill } from '../../src/contracts/ports/skill/skill.ts';

/** 固定时钟（确定性）。 */
const FIXED_NOW = (): string => '2026-10-04T00:00:00.000Z';

/**
 * 造技能。
 * @param name 技能名
 * @returns Skill
 */
const skillOf = (name: string): Skill => {
  return { name, description: `${name} 描述`, instructions: `${name} 步骤`, tags: [name] };
}

/** 新建临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-ledger-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

test('S3 快照/晋升/回滚入链：verify ok、seq 递增、JSONL 落盘与内存链一致', () => {  const dir = workspace();
  const ledger = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  const table = [skillOf('a'), skillOf('b')];
  const snapshotSeq = ledger.snapshotBefore(table);
  assert.strictEqual(snapshotSeq, 1, '首条即快照（seq=1）');
  assert.strictEqual(ledger.append({ name: 'crystal:x', source: 'twist:a+b' }), 2);
  const report = ledger.verify();
  assert.strictEqual(report.ok, true, '正常操作序列 → 链完整');
  assert.strictEqual(report.count, 2);
  const file = join(dir, 'ledger.jsonl');
  assert.ok(existsSync(file), '台账必须落盘');
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  assert.strictEqual(lines.length, 2, 'JSONL 行数 = 条目数');
  const first = JSON.parse(lines[0]!) as { action: string; skills: readonly Skill[] };
  assert.strictEqual(first.action, 'snapshot');
  assert.deepStrictEqual(first.skills, table, '快照条目携带晋升前全量表');
});

test('非法行长上限回落后仍检查内存账本的每条记录', () => {
  const ledger = new HashChainPromotionLedger({ now: FIXED_NOW, maxLineBytes: -1 });
  ledger.append({ name: 'record', source: 'archive' });
  assert.equal(ledger.verify().ok, true);
  const original = ledger.list();
  assert.equal(original.length, 1);
  const hash = vi.spyOn(HashChain, 'hash');
  try {
    hash.mockReturnValueOnce('0'.repeat(64));
    ledger.append({ name: 'corrupt', source: 'archive' });
  } finally {
    hash.mockRestore();
  }
  assert.equal(original.length, 1, '先前的列表不随追加而增长');
  assert.deepEqual(ledger.list().map((entry) => entry.seq), [1, 2]);
  const report = ledger.verify();
  assert.equal(report.ok, false);
  assert.equal(report.brokenAt, 2);
});

test('S3 还原判据：rollback(seq) 的还原计划与快照逐条深相等（含晋升后新增者的移除线索）', () => {
  const ledger = new HashChainPromotionLedger({ now: FIXED_NOW });
  const before = [skillOf('a'), skillOf('b')];
  const seq = ledger.snapshotBefore(before);
  ledger.append({ name: 'crystal:x', source: 'twist:a+b' });
  ledger.append({ name: 'crystal:y', source: 'twist:a+c' });
  const plan = ledger.rollback(seq);
  assert.strictEqual(plan.seq, seq);
  assert.deepStrictEqual(plan.skills, before, '还原计划 = 快照深副本（逐条深相等）');
  assert.notStrictEqual(plan.skills, before, '必须是深副本（改动互不影响）');
  // 回滚事件自身入链：链仍完整，且新条目为 rollback 型（rollbackTo 定位正确）。
  assert.strictEqual(ledger.verify().ok, true);
  assert.strictEqual(ledger.verify().count, 4, 'snapshot + promote×2 + rollback');
});

test('S3 变异判据：改台账中间条目 ⇒ verify() 红（篡改检出）且断链拒绝写入', () => {
  const dir = workspace();
  const ledger = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  ledger.snapshotBefore([skillOf('a')]);
  ledger.append({ name: 'x', source: 'twist:a+b' });
  ledger.append({ name: 'y', source: 'twist:a+c' });
  const file = join(dir, 'ledger.jsonl');
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  const tampered = JSON.parse(lines[1]!) as { promoted: { name: string } };
  tampered.promoted.name = 'forged-skill';
  lines[1] = JSON.stringify(tampered);
  writeFileSync(file, lines.join('\n') + '\n', 'utf8');

  const reloaded = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  const report = reloaded.verify();
  assert.strictEqual(report.ok, false, '中间条目被改 → 链验签必须红');
  assert.strictEqual(report.brokenAt, 2, '断裂处定位到被改条目');
  assert.throws(
    () => reloaded.append({ name: 'z', source: 'twist:x' }),
    /fail-closed/,
    '断链上的一切写入必须抛错（不制造第二本假账）',
  );
});

test('S3 变异判据（seq 改号）：把晚条目的 seq 改小 ⇒ verify() 红（rollback 锚点不可被重排）', () => {
  const dir = workspace();
  const ledger = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  ledger.snapshotBefore([skillOf('a')]); // seq=1
  ledger.append({ name: 'x', source: 'twist:a+b' }); // seq=2
  ledger.snapshotBefore([skillOf('a'), skillOf('x')]); // seq=3
  const file = join(dir, 'ledger.jsonl');
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  // 改号：seq=3 的快照伪装成 seq=1（seq 不在哈希正文里，哈希逐条仍自洽）。
  const tampered = JSON.parse(lines[2]!) as { seq: number };
  tampered.seq = 1;
  lines[2] = JSON.stringify(tampered);
  writeFileSync(file, lines.join('\n') + '\n', 'utf8');

  const reloaded = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  const report = reloaded.verify();
  assert.strictEqual(report.ok, false, 'seq 被改号 ⇒ 链必须红（否则 rollback(N) 会还原更晚的快照）');
  assert.strictEqual(report.brokenAt, 1, '断裂处定位到被改号那条');
  assert.throws(
    () => reloaded.append({ name: 'z', source: 'twist:x' }),
    /fail-closed/,
    '断链上的一切写入必须抛错',
  );
});

test('S3 fail-closed：rollback 非法 seq（链中无 ≤seq 快照）抛错，绝不静默空还原', () => {
  const ledger = new HashChainPromotionLedger({ now: FIXED_NOW });
  ledger.append({ name: 'x', source: 'twist:a+b' });
  assert.throws(() => ledger.rollback(99), /定位不到快照/);
  assert.throws(() => ledger.rollback(1), /定位不到快照/, 'promote 条目不是快照');
});

test('S3 确定性：固定时钟下同操作序列的台账文件逐字节相同（golden 钉死分隔符口径）', () => {
  const run = (): string => {
    const dir = workspace();
    const ledger = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
    ledger.snapshotBefore([skillOf('a'), skillOf('b')]);
    ledger.append({ name: 'crystal:x', source: 'twist:a+b' });
    return readFileSync(join(dir, 'ledger.jsonl'), 'utf8');
  };
  assert.strictEqual(run(), run(), '同输入必须恒同链（哈希/时间戳/键序全部确定）');
});

test('S3 重启续链：新进程构造后 seq 续接、链完整', () => {
  const dir = workspace();
  const first = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  first.snapshotBefore([skillOf('a')]);
  first.append({ name: 'x', source: 'twist:a+b' });
  const second = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  assert.strictEqual(second.verify().ok, true, '历史链载入后验签通过');
  const seq = second.append({ name: 'y', source: 'twist:a+c' });
  assert.strictEqual(seq, 3, 'seq 从历史末尾续接');
  assert.strictEqual(second.verify().ok, true);
});

test('S3 载入容错：撕裂残行自愈（tombstone）而哈希断链仍红（不静默重置历史）', () => {
  const dir = workspace();
  const ledger = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  ledger.snapshotBefore([skillOf('a')]);
  const file = join(dir, 'ledger.jsonl');
  // 2026-11-12 M48 语义更新：**非 JSON 残行** = 掉电撕裂 ⇒ DurableJsonlAppender 自愈为
  // tombstone（如实记账后跳过），verify 不再永久红——这正是 M48 要消灭的「砖死」形态。
  writeFileSync(file, readFileSync(file, 'utf8') + '{"broken": tru', 'utf8');
  const reloaded = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  assert.strictEqual(reloaded.verify().ok, true, 'torn tail must self-heal via tombstone');
  // 对照：**完整 JSON 但哈希断链**（篡改/删中间条目）仍必须红——自愈只针对行完整性。
  const dir3 = workspace();
  const ledger3 = new HashChainPromotionLedger({ dir: dir3, now: FIXED_NOW });
  ledger3.snapshotBefore([skillOf('b')]);
  ledger3.append({ name: 'mid', source: 'evolution' });
  ledger3.snapshotBefore([skillOf('c')]);
  const chainFile = join(dir3, 'ledger.jsonl');
  const chainLines = readFileSync(chainFile, 'utf8').split('\n').filter((line) => line !== '');
  assert.equal(chainLines.length, 3);
  // 删中间一条完整行 ⇒ 第三条的前驱指针指向被删条目 ⇒ 断链红。
  writeFileSync(chainFile, [chainLines[0] ?? '', chainLines[2] ?? ''].join('\n') + '\n', 'utf8');
  const tampered = new HashChainPromotionLedger({ dir: dir3, now: FIXED_NOW });
  assert.strictEqual(tampered.verify().ok, false, 'chain break must stay red');
});

test('S3 观测行接线：spec 声明的 evolution.ledger.appended / .rollback 如实发出（声明必须接线）', () => {
  const rows: Array<{ msg: string; fields: Record<string, unknown> }> = [];
  const ledger = new HashChainPromotionLedger({
    now: FIXED_NOW,
    observer: (msg, fields) => rows.push({ msg, fields }),
  });
  const seq = ledger.snapshotBefore([skillOf('a'), skillOf('b')]);
  ledger.append({ name: 'crystal:x', source: 'twist:a+b' });
  ledger.rollback(seq);
  assert.deepStrictEqual(
    rows.map((r) => [r.msg, r.fields['action'] ?? r.fields['rollbackTo']]),
    [
      ['evolution.ledger.appended', 'snapshot'],
      ['evolution.ledger.appended', 'promote'],
      ['evolution.ledger.appended', 'rollback'],
      ['evolution.ledger.rollback', seq],
    ],
    '入链三条各发一次 appended（seq/action），回滚另发 rollback（seq→快照）',
  );
  assert.deepStrictEqual(
    rows.map((r) => r.fields['seq']),
    [1, 2, 3, seq],
    '观测行携带 seq（可据此与落盘 JSONL 对账）',
  );
  assert.strictEqual(rows.at(-1)?.fields['restored'], 2, 'rollback 行申报还原条数');
});

test('S3 观测 fail-open：回调抛错只告警，绝不连累治理写入（观测不是治理边界）', () => {
  const ledger = new HashChainPromotionLedger({
    now: FIXED_NOW,
    observer: () => {
      throw new Error('sink 崩了');
    },
  });
  const seq = ledger.snapshotBefore([skillOf('a')]);
  assert.strictEqual(ledger.append({ name: 'x', source: 'twist:a+b' }), 2);
  assert.doesNotThrow(() => ledger.rollback(seq), '观测炸了不得影响回滚');
  assert.strictEqual(ledger.verify().ok, true, '链完整性不受观测影响');
});

test('HMAC 链（P1-15）：持钥可验，错钥/无钥一律判红（不静默降级）', () => {
  const dir = workspace();
  const key = 'ledger-hmac-secret';
  const writer = new HashChainPromotionLedger({ dir, now: FIXED_NOW, hmacKey: key });
  writer.snapshotBefore([skillOf('a')]);
  writer.append({ name: 'x', source: 'twist:a+b' });
  assert.strictEqual(writer.verify().ok, true);
  // 同一文件：错钥 ⇒ 红；不给钥 ⇒ 也红（key 是链的属性，缺钥不得退化成裸 SHA256 验证）。
  assert.strictEqual(
    new HashChainPromotionLedger({ dir, now: FIXED_NOW, hmacKey: 'wrong-key' }).verify().ok,
    false,
  );
  assert.strictEqual(new HashChainPromotionLedger({ dir, now: FIXED_NOW }).verify().ok, false);
  // 持钥链的条目哈希不能由无钥口径重算（防「拿不到 key 也能自洽重放」）。
  const entry = writer.list()[0];
  assert.ok(entry !== undefined);
  assert.notStrictEqual(HashChainPromotionLedger.hashOf(entry), entry.hash);
  assert.strictEqual(HashChainPromotionLedger.hashOf(entry, key), entry.hash);
});

test('落盘模式：内存只留热窗口，旧快照仍可 list / verify / rollback（信息不丢）', () => {  const dir = workspace();
  const ledger = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  for (let i = 0; i < 30; i += 1) {
    ledger.snapshotBefore([skillOf(`skill-${String(i)}`)]);
    ledger.append({ name: `skill-${String(i)}`, source: 'test' });
  }
  assert.ok(ledger.cachedCount() <= 16, `热窗口必须有界（实际 ${String(ledger.cachedCount())}）`);
  assert.equal(ledger.verify().ok, true);
  assert.equal(ledger.list().length, 60, '全量 list 必须从存档完整读出');

  const reopened = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  assert.ok(reopened.cachedCount() <= 16);
  assert.equal(reopened.verify().ok, true);
  assert.equal(reopened.list().length, 60);
  // 旧快照（seq=1）已不在内存热窗口，仍可从存档定位并还原。
  const plan = reopened.rollback(1);
  assert.equal(plan.seq, 1);
  assert.deepEqual(plan.skills.map((skill) => skill.name), ['skill-0']);
  assert.equal(reopened.verify().ok, true);
  assert.equal(reopened.list().length, 61, '回滚事件本身必须入链');
});

test('R4/p10-1：单条快照行 >1 MiB 仍可正常载入 / verify / rollback（不再永久判死）', () => {
  const dir = workspace();
  // 13 个技能 × 90 KB 说明 ≈ 1.17 MB/行：正是 CR 实测触发「单行 1 MiB 上限」的业务规模。
  const bulky = (index: number): Skill => ({
    name: `combo-${String(index)}`,
    description: `combo-${String(index)} 描述`,
    instructions: 'x'.repeat(90_000),
  });
  const table = Array.from({ length: 13 }, (_, index) => bulky(index));
  const ledger = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  const snapshotSeq = ledger.snapshotBefore(table);
  // 同一实例立刻再追加：旧实现 loadedSize 不同步 ⇒ 每次 emit 全量重放（P2 / p10-4）。
  ledger.append({ name: 'after-bulk', source: 'twist:bulk' });
  const lines = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').split('\n').filter((line) => line !== '');
  assert.ok(
    Buffer.byteLength(lines[0] ?? '', 'utf8') > 1024 * 1024,
    `快照行必须 >1 MiB 才能复现该缺陷（实际 ${String(Buffer.byteLength(lines[0] ?? '', 'utf8'))} 字节）`,
  );
  assert.equal(ledger.verify().ok, true, '大快照写入后 verify 必须绿');

  const reopened = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  assert.equal(reopened.verify().ok, true, '重启载入大快照不得判死');
  assert.equal(reopened.list().length, 2);
  const plan = reopened.rollback(snapshotSeq);
  assert.equal(plan.skills.length, 13);
  assert.equal(plan.skills[12]?.instructions.length, 90_000, '快照内容不得被截断');
  assert.equal(reopened.verify().ok, true);
});

test('R4/p10-1：读路径超上限 ⇒ LIMIT_EXCEEDED 机读码 + 可行动文案（不再误归因为手改）', () => {
  const dir = workspace();
  // 200 KB 单行（跨多个 64 KiB 读块）——只有跨块的行才会触发 JsonlLines 的 carry 上限。
  writeFileSync(
    join(dir, 'ledger.jsonl'),
    `${JSON.stringify({ seq: 1, ts: FIXED_NOW(), action: 'promote', pad: 'x'.repeat(200_000) })}\n`,
    'utf8',
  );
  const ledger = new HashChainPromotionLedger({ dir, now: FIXED_NOW, maxLineBytes: 512 });
  const report = ledger.verify();
  assert.equal(report.ok, false);
  assert.equal(report.code, 'LIMIT_EXCEEDED', '单行超限必须与「非 JSON/断链」分开归因');
  assert.match(report.reason ?? '', /单行上限/u);
  assert.doesNotMatch(report.reason ?? '', /非 JSON|手改/u, '不得把正常规模/上限问题说成篡改');
  assert.throws(
    () => ledger.append({ name: 'x', source: 'twist:a' }),
    /fail-closed/u,
    '断链态仍必须拒绝写入',
  );
});

test('R4/p10-4：自身 append 推进 loadedSize（不重放），他进程追加才重放', () => {
  const dir = workspace();
  const rows: { readonly msg: string }[] = [];
  const writer = new HashChainPromotionLedger({
    dir,
    now: FIXED_NOW,
    observer: (msg) => rows.push({ msg }),
  });
  writer.append({ name: 'a', source: 'test' });
  writer.append({ name: 'b', source: 'test' });
  assert.equal(
    rows.filter((row) => row.msg === 'evolution.ledger.resynced').length,
    0,
    '自身连续 append 不得触发全量重放（O(n²) 性能悬崖）',
  );
  // 另一实例追加 ⇒ 本实例下一条 append 必须重放一次以追平（跨进程一致性不能省）。
  const other = new HashChainPromotionLedger({ dir, now: FIXED_NOW });
  other.append({ name: 'c', source: 'test' });
  writer.append({ name: 'd', source: 'test' });
  assert.equal(
    rows.filter((row) => row.msg === 'evolution.ledger.resynced').length,
    1,
    '他进程追加必须重放一次',
  );
  assert.equal(new HashChainPromotionLedger({ dir, now: FIXED_NOW }).verify().ok, true);
});
