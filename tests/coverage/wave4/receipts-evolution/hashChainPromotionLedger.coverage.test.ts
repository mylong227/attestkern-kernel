/**
 * 覆盖补测：`src/kernel/governance/hashChainPromotionLedger.ts`（哈希链晋升台账）。
 *
 * 既有判据钉的是「正常链 + 重启续链 + 中间条目篡改」；这里补**损坏与恢复面**：
 *  - 坏行 / 前驱不连续 / 哈希不匹配 在 `load` 与 `verify` 两条读路径上分别报码；
 *  - 撕裂标记（tombstone）与空行在 load / verify / list / rollback 四处同口径跳过；
 *  - 断链上的一切写入 fail-closed（含「另一进程追加后重放才发现断链」）；
 *  - 落盘失败转类型化错误；纯内存模式的 list/rollback/hashOf。
 *
 * 临时目录前缀 `attestkern-cov-p-`（与 wave4 约定一致）。
 */
import assert from 'node:assert/strict';
import { afterAll, test } from 'vitest';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HashChainPromotionLedger } from '../../../../src/kernel/governance/hashChainPromotionLedger.ts';
import { HashChain } from '../../../../src/kernel/receipts/hashChain.ts';
import type {
  PromotionLedgerEntry,
} from '../../../../src/contracts/ports/runtime/evolution.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';

const FIXED_NOW = '2026-12-06T00:00:00.000Z';

/** 造技能。 */
const skillOf = (name: string): Skill => ({
  name,
  description: `${name} 描述`,
  instructions: `${name} 步骤`,
  tags: [name],
});

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-p-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** 造一条**哈希自洽**的台账条目（skills/promoted/rollbackTo 按需给）。 */
const entryOf = (
  seq: number,
  action: PromotionLedgerEntry['action'],
  prev: string,
  extra: Partial<PromotionLedgerEntry> = {},
): PromotionLedgerEntry => {
  const base = { seq, ts: FIXED_NOW, action, ...extra, prev, hash: '' } as PromotionLedgerEntry;
  return { ...base, hash: HashChainPromotionLedger.hashOf(base) };
};

/** 写 JSONL 文件。 */
const writeLines = (path: string, lines: readonly string[]): void => {
  writeFileSync(path, lines.map((line) => `${line}\n`).join(''), 'utf8');
};

/** 读 JSONL 行（去掉尾空行）。 */
const readLines = (path: string): string[] =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');

test('纯内存模式：list/verify/hashOf/rollback 全部可用（flush 直接返回）', () => {
  const ledger = new HashChainPromotionLedger({ now: () => FIXED_NOW });
  const snapshotSeq = ledger.snapshotBefore([skillOf('a'), skillOf('b')]);
  ledger.append({ name: 'crystal:x', source: 'twist:a+b' });
  assert.equal(ledger.verify().count, 2);
  assert.equal(ledger.cachedCount(), 2);
  const entries = ledger.list();
  assert.deepEqual(
    entries.map((entry) => entry.action),
    ['snapshot', 'promote'],
  );
  const first = entries[0]!;
  assert.equal(HashChainPromotionLedger.hashOf(first), first.hash, 'hashOf 与入链口径同一实现');
  assert.notEqual(
    HashChainPromotionLedger.hashOf(first, 'hmac-key'),
    first.hash,
    '给了 HMAC 密钥必须算出不同哈希',
  );

  const plan = ledger.rollback(snapshotSeq);
  assert.deepEqual(
    plan.skills.map((skill) => skill.name),
    ['a', 'b'],
  );
  assert.equal(ledger.verify().ok, true, '回滚事件自身入链后链仍完整');
});

test('落盘续链：同一目录新建台账可续链并按文件定位回滚目标', () => {
  const dir = workspace();
  const first = new HashChainPromotionLedger({ dir, now: () => FIXED_NOW });
  const snapshotSeq = first.snapshotBefore([skillOf('keep')]);
  first.append({ name: 'crystal:y', source: 'twist:a+c' });

  const reopened = new HashChainPromotionLedger({ dir, now: () => FIXED_NOW });
  assert.equal(reopened.verify().count, 2, '重启后从文件末尾续链');
  reopened.append({ name: 'crystal:z', source: 'twist:b+c' });
  assert.equal(reopened.verify().count, 3);
  const plan = reopened.rollback(snapshotSeq);
  assert.deepEqual(
    plan.skills.map((skill) => skill.name),
    ['keep'],
    '文件模式 rollback 用流式定位快照',
  );
});

test('空行与撕裂标记：load/verify/list/rollback 同口径跳过', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  const snapshot = entryOf(1, 'snapshot', HashChain.GENESIS, { skills: [skillOf('a')] });
  writeLines(path, [
    '',
    JSON.stringify({ kind: 'torn', at: FIXED_NOW, bytesLost: 7 }),
    `   `,
    JSON.stringify(snapshot),
  ]);
  const ledger = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  assert.equal(ledger.verify().count, 1, '空行与 tombstone 不是业务条目');
  assert.equal(ledger.list().length, 1);
  const plan = ledger.rollback(1);
  assert.deepEqual(
    plan.skills.map((skill) => skill.name),
    ['a'],
    'rollback 定位快照时同样跳过 tombstone',
  );
});

test('快照条目缺 skills：rollback 还原为空表而不是抛错', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  writeLines(path, [JSON.stringify(entryOf(1, 'snapshot', HashChain.GENESIS))]);
  const ledger = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  assert.equal(ledger.verify().ok, true);
  const plan = ledger.rollback(1);
  assert.deepEqual(plan.skills, [], 'snapshot.skills 缺失按空表还原（fail-closed 不猜）');
});

test('坏行：load 置 broken、verify 如实回报、list 保留可解析前缀、写入被拒', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  writeLines(path, [
    JSON.stringify(entryOf(1, 'snapshot', HashChain.GENESIS, { skills: [skillOf('a')] })),
    'not-json-at-all',
  ]);
  const ledger = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  const report = ledger.verify();
  assert.equal(report.ok, false);
  assert.match(report.reason ?? '', /非 JSON/u);
  assert.equal(ledger.list().length, 1, 'list 保留坏行之前的可解析前缀');
  assert.throws(
    () => ledger.append({ name: 'crystal:x', source: 'twist:a+b' }),
    /台账链已断裂/u,
    '断链上不得继续写（否则制造第二本假账）',
  );
  assert.throws(
    () => ledger.rollback(1),
    /台账链已断裂/u,
    'rollback 入链同样被断链拦截',
  );
});

test('verify：运行期被追加的坏行 / 被改内容的条目分别报码', () => {
  const dir = workspace();
  const ledger = new HashChainPromotionLedger({ dir, now: () => FIXED_NOW });
  ledger.snapshotBefore([skillOf('a')]);
  ledger.append({ name: 'crystal:x', source: 'twist:a+b' });
  const path = join(dir, 'ledger.jsonl');

  // 1) 另一进程追加了坏行：verify 的流式重算检出「非 JSON」。
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, `${original}garbage-line\n`, 'utf8');
  const badLine = ledger.verify();
  assert.equal(badLine.ok, false);
  assert.match(badLine.reason ?? '', /非 JSON/u);

  // 2) 中间条目被改内容：哈希不匹配。
  const lines = readLines(path);
  const tampered = JSON.parse(lines[0]!) as PromotionLedgerEntry;
  (tampered as unknown as { ts: string }).ts = '2026-12-07T00:00:00.000Z';
  writeLines(path, [JSON.stringify(tampered), ...lines.slice(1).filter((line) => line !== 'garbage-line')]);
  const hashBroken = ledger.verify();
  assert.equal(hashBroken.ok, false);
  assert.match(hashBroken.reason ?? '', /哈希不匹配/u);
});

test('verify：路径在运行期变成目录 ⇒ 读失败转类型化失败报告（不裸抛）', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  const ledger = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  ledger.snapshotBefore([skillOf('a')]);
  rmSync(path);
  mkdirSync(path);
  const report = ledger.verify();
  assert.equal(report.ok, false);
  assert.match(report.reason ?? '', /非 JSON/u);
});

test('load：构造时路径已是目录 ⇒ 读失败被收敛为 broken（不抛构造器异常）', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  mkdirSync(path);
  const ledger = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  assert.equal(ledger.verify().ok, false, '目录路径必须置 broken 而不是抛穿构造器');
});

test('前驱不连续：load 检出并置 broken（写入被拒）', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  const first = entryOf(1, 'snapshot', HashChain.GENESIS, { skills: [] });
  const second = entryOf(2, 'promote', 'deadbeef', { promoted: { name: 'x', source: 'y' } });
  writeLines(path, [JSON.stringify(first), JSON.stringify(second)]);
  const ledger = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  const report = ledger.verify();
  assert.equal(report.ok, false);
  assert.match(report.reason ?? '', /前驱不连续/u);
  assert.throws(
    () => ledger.append({ name: 'crystal:y', source: 'twist:a+c' }),
    /台账链已断裂/u,
  );
});

test('重放时才发现断链：emit 内置锁内重放后必须 fail-closed 拒绝写入', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  const ledger = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  ledger.snapshotBefore([skillOf('a')]);
  // 外部（另一进程）追加坏行：文件变大 ⇒ emit 的 resyncIfGrew 会重放并检出断链。
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, `${original}external-garbage\n`, 'utf8');
  assert.throws(
    () => ledger.append({ name: 'crystal:x', source: 'twist:a+b' }),
    /台账链已断裂/u,
    '重放检出断链后 emitUnlocked 必须拒绝（不得沿用内存里的旧链尾）',
  );
});

const isRoot = process.getuid?.() === 0;
test.skipIf(isRoot)('落盘失败：追加写被拒 ⇒ 类型化「台账落盘失败」（内存链不前进）', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  const ledger = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  ledger.snapshotBefore([skillOf('a')]);
  assert.equal(ledger.verify().count, 1);
  chmodSync(path, 0o444);
  try {
    assert.throws(
      () => ledger.append({ name: 'crystal:x', source: 'twist:a+b' }),
      /台账落盘失败/u,
      '写不进盘的台账视为不可用',
    );
  } finally {
    chmodSync(path, 0o666);
  }
  assert.equal(ledger.verify().count, 1, '落盘失败后内存链不得前进');
});

test('热窗口：纯内存保留全链，落盘模式只保留最近 16 条', () => {
  // 内存模式：20 次入链后保留全部 20 条（裁剪会让 verify/rollback 看不到首条与旧快照）。
  const memory = new HashChainPromotionLedger({ now: () => FIXED_NOW });
  for (let index = 0; index < 20; index += 1) {
    memory.append({ name: `crystal:${String(index)}`, source: `twist:${String(index)}` });
  }
  assert.equal(memory.cachedCount(), 20, '纯内存台账保留全链');
  const memoryReport = memory.verify();
  assert.equal(memoryReport.ok, true, '纯内存台账不得因裁剪自判断链');
  assert.equal(memoryReport.count, 20);

  // 落盘模式：重启载入 20 条后热窗口同样是 16。
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  const lines: string[] = [];
  let prev = HashChain.GENESIS;
  for (let index = 0; index < 20; index += 1) {
    const entry = entryOf(index + 1, 'promote', prev, {
      promoted: { name: `p-${String(index)}`, source: `s-${String(index)}` },
    });
    lines.push(JSON.stringify(entry));
    prev = entry.hash;
  }
  writeLines(path, lines);
  const reopened = new HashChainPromotionLedger({ path, now: () => FIXED_NOW });
  assert.equal(reopened.cachedCount(), 16, '载入热窗口 = 16');
  assert.equal(reopened.verify().count, 20);
  assert.equal(reopened.list().length, 20, 'list 流式返回全链而不是热窗口');
});

test('缺省依赖：不传 now / 不传 observer 走保守默认，注入了 observer 就收到观测行', () => {
  const defaulted = new HashChainPromotionLedger();
  const seq = defaulted.append({ name: 'crystal:default', source: 'twist:a+b' });
  assert.equal(seq, 1);
  assert.equal(defaulted.verify().count, 1);
  assert.equal(typeof defaulted.list()[0]?.ts, 'string', '缺省 now 必须是 ISO 时间戳');

  const seen: string[] = [];
  const observed = new HashChainPromotionLedger({
    now: () => FIXED_NOW,
    observer: (msg) => seen.push(msg),
  });
  observed.snapshotBefore([skillOf('a')]);
  observed.rollback(1);
  assert.ok(seen.includes('evolution.ledger.appended'), '注入的 observer 必须收到入链观测');
  assert.ok(seen.includes('evolution.ledger.rollback'), '回滚必须发 rollback 观测');
});

test('观测回调抛错：只告警不连累治理写入（观测不是治理边界）', () => {
  const ledger = new HashChainPromotionLedger({
    now: () => FIXED_NOW,
    observer: () => {
      throw new Error('observer boom');
    },
  });
  const seq = ledger.snapshotBefore([skillOf('a')]);
  assert.equal(seq, 1, '观测失败不得让入链失败');
  assert.equal(ledger.verify().ok, true);
  assert.equal(ledger.cachedCount(), 1);
});

test('rollback 找不到快照：抛错而不是静默空还原', () => {
  const dir = workspace();
  const ledger = new HashChainPromotionLedger({ dir, now: () => FIXED_NOW });
  ledger.append({ name: 'crystal:x', source: 'twist:a+b' });
  assert.throws(() => ledger.rollback(1), /定位不到快照/u);
});
