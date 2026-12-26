/**
 * 账本写入压力（M48）：并发追加零丢失 + 撕裂恢复后账实一致。
 *
 *  A. JsonlBoundedLog 实例级串行队列：50 并发 appendEntry 全部落账（修复前：后写者
 *     覆盖前写者，样本静默丢失）；
 *  B. HashChainPromotionLedger 双实例交错 emit：PathLock + 锁内 resync 保证两条内存链
 *     不再各自成假账（修复前：交错追加在下次 verify 互相判死）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { JsonlBoundedLog } from '../../src/kernel/adapters/memory/jsonlBoundedLog.ts';
import { HashChainPromotionLedger } from '../../src/kernel/governance/hashChainPromotionLedger.ts';
import { DurableJsonlAppender } from '../../src/kernel/util/durableJsonlAppender.ts';

interface Sample {
  readonly n: number;
}

const isSample = (value: unknown): value is Sample =>
  typeof value === 'object' && value !== null && typeof (value as Sample).n === 'number';

test('压力：50 并发 appendEntry 零丢失，账实一致', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-ledger-stress-'));
  const log = new JsonlBoundedLog<Sample>(join(root, 'samples.jsonl'), 10_000, isSample);
  await Promise.all(
    Array.from({ length: 50 }, (_, i) => log.appendEntry({ n: i })),
  );
  const entries = await log.read();
  assert.equal(entries.length, 50);
  assert.deepEqual(
    entries.map((entry) => entry.n).sort((a, b) => a - b),
    Array.from({ length: 50 }, (_, i) => i),
  );
});

test('压力：晋升台账双实例交错 emit —— 链始终可 verify，seq 连续', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-ledger-stress-'));
  const dir = join(root, 'evolution');
  const mk = (): HashChainPromotionLedger =>
    new HashChainPromotionLedger({ dir, observer: () => undefined });
  const a = mk();
  const b = mk();
  const aSeqs: number[] = [];
  const bSeqs: number[] = [];
  // 两个「进程」交错各 emit 20 条；锁内 resync 让每个实例在写入前追平对方。
  for (let i = 0; i < 20; i += 1) {
    aSeqs.push(a.append({ name: `skill-a-${String(i)}`, source: 'evolution' }));
    bSeqs.push(b.append({ name: `skill-b-${String(i)}`, source: 'evolution' }));
  }
  const winner = mk();
  const report = winner.verify();
  assert.equal(report.ok, true, `ledger verify must pass: ${JSON.stringify(report)}`);
  assert.equal(report.count, 40);
  // 全部 seq 1..40 无洞（两个实例各自看到的 seq 是全局单调的）。
  const allSeqs = [...aSeqs, ...bSeqs].sort((x, y) => x - y);
  assert.deepEqual(allSeqs, Array.from({ length: 40 }, (_, i) => i + 1));
});

test('压力：撕裂尾行修复后账本行数守恒（内容不静默丢失超过残行）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-ledger-stress-'));
  const path = join(root, 'ledger.jsonl');
  const appender = new DurableJsonlAppender(path);
  for (let i = 0; i < 100; i += 1) {
    appender.appendSync(JSON.stringify({ n: i }));
  }
  const healthy = await readFile(path, 'utf8');
  const goodLines = healthy.split('\n').filter((line) => line !== '').length;
  assert.equal(goodLines, 100);
  const write = await import('node:fs/promises');
  // 每轮独立文件、从尾部撕掉递增字节（模拟反复掉电），自愈一次后检查守恒：
  // 至多 1 条 tombstone、完好历史行只可能少（被撕进残行），绝不整体消失。
  for (const cut of [1, 5, 17, 40, 90]) {
    const fresh = join(root, `ledger-${String(cut)}.jsonl`);
    await write.writeFile(fresh, healthy.slice(0, healthy.length - cut), 'utf8');
    const healed = new DurableJsonlAppender(fresh);
    healed.appendSync('{"final":true}');
    const lines = healed.readSync();
    const tombstones = lines.filter((line) => DurableJsonlAppender.isTombstone(line)).length;
    // 撕掉的字节可能恰好落在行边界（等于没撕）⇒ tombstone 为 0；否则恰 1 条。
    assert.ok(tombstones === 0 || tombstones === 1, `cut=${String(cut)}: at most one tombstone`);
    const intact = lines.length - tombstones;
    assert.ok(intact >= 90 && intact <= 100, `cut=${String(cut)}: intact history preserved (${String(intact)})`);
    assert.equal(lines.at(-1), '{"final":true}');
  }
});
