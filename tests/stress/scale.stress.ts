/**
 * 压力测试：规模面（事件日志 / JSONL 存储 / 回执链）。
 *
 * 这些用例不进 `npm test`（后缀 `.stress.ts`），由 `npm run stress` 单独跑；
 * 目标是在**有界时间**内证明线性度与不变量，而不是跑分。所有阈值取实测值的 4-10 倍。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AuditPacks, JsonlStorage, ReceiptChain, type SessionEvent } from '../../src/index.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';

/** 造一条确定性的会话事件。 */
const eventOf = (seq: number, sessionId = 'stress'): SessionEvent => {
  return {
    id: `ev-${String(seq)}`,
    type: seq % 2 === 0 ? 'assistant' : 'user',
    sessionId,
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload: { content: `payload-${String(seq)}-${'x'.repeat(120)}` },
  };
}

test('stress.eventlog：20k 事件追加 / 全量读 / 快照 / 回卷 / 水合', () => {
  const log = new AppendOnlyEventLog();
  const started = Date.now();
  for (let index = 1; index <= 20_000; index += 1) log.append(eventOf(index));
  const all = log.all();
  assert.equal(all.length, 20_000);
  // all() 是防御性拷贝：改返回值不影响日志。
  (all as SessionEvent[]).pop();
  assert.equal(log.size(), 20_000);
  // 快照冻结且引用稳定。
  const snapshot = log.snapshot();
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(log.snapshot(), snapshot);
  // 回卷 + 越界拒绝。
  assert.equal(log.rewindTo(10_000), 10_000);
  assert.throws(() => log.rewindTo(-1));
  assert.throws(() => log.rewindTo(10_001));
  // 水合：hydrate 是追加语义（不是重置），在新实例上水合 20k。
  const hydrated = new AppendOnlyEventLog();
  hydrated.hydrate(Array.from({ length: 20_000 }, (_, index) => eventOf(index + 1)));
  assert.equal(hydrated.size(), 20_000);
  assert.ok(Date.now() - started < 10_000, '20k 事件规模应远低于 10s');
});

test('stress.jsonl：40 会话 × 25 事件往返 + 损坏尾行拒绝读取并保留原文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-stress-jsonl-'));
  try {
    const storage = new JsonlStorage(dir);
    const started = Date.now();
    for (let session = 0; session < 40; session += 1) {
      const events = Array.from({ length: 25 }, (_, index) =>
        eventOf(index + 1, `s${String(session)}`),
      );
      await storage.save(`s${String(session)}`, events);
    }
    for (let session = 0; session < 40; session += 1) {
      assert.equal((await storage.load(`s${String(session)}`)).length, 25);
    }
    assert.ok(Date.now() - started < 15_000, '40×25 往返应远低于 15s');

    // 2026-12-12 CR5：撕裂尾行（末尾无换行）自愈为 tombstone，历史保留、追加可继续。
    const file = join(dir, 's0.jsonl');
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    const damaged = `${lines.slice(0, -1).join('\n')}\n${lines.at(-1)?.slice(0, 10)}`;
    writeFileSync(file, damaged, 'utf8');
    const healed = await storage.load('s0');
    assert.equal(healed.length, 24, '撕裂尾行丢弃，前 24 条保留');
    assert.match(readFileSync(file, 'utf8'), /"kind":"torn"/u);

    // 中间行损坏仍必须拒绝整次读取（fail-closed），原字节保留以便备份和人工恢复。
    const middle = readFileSync(file, 'utf8').split('\n');
    const broken = [...middle];
    broken[5] = '{broken';
    writeFileSync(file, broken.join('\n'), 'utf8');
    await assert.rejects(storage.load('s0'), /损坏事件/);
    assert.equal(readFileSync(file, 'utf8'), broken.join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stress.receipts：300 顺序 + 50 并发追加零分叉，带外摘要可检尾截断', async () => {
  const chain = new ReceiptChain({ issuerId: 'stress-issuer' });
  for (let index = 0; index < 300; index += 1) {
    await chain.append({
      sessionId: 's',
      action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
    });
  }
  const concurrent = await Promise.all(
    Array.from({ length: 50 }, (_, index) =>
      chain.append({
        sessionId: 's',
        action: {
          kind: 'model_call',
          model: 'mock',
          promptDigest: String(index).padStart(64, '0'),
          ok: true,
        },
      }),
    ),
  );
  assert.deepEqual(
    concurrent.map((receipt) => receipt.payload.seq),
    Array.from({ length: 50 }, (_, index) => 301 + index),
  );
  const receipts = chain.export();
  assert.equal(receipts.length, 350);
  for (let index = 1; index < receipts.length; index += 1) {
    assert.equal(
      receipts[index]?.payload.previousReceiptHash,
      ReceiptChain.hashOf(receipts[index - 1]!.payload),
      `第 ${String(index)} 条前驱必须接上一条`,
    );
  }
  const pack = { issuerId: 'stress-issuer', exportedAt: '2026-11-06T00:00:00.000Z', receipts };
  assert.equal(AuditPacks.verify(pack).ok, true);
  const expected = { receiptCount: receipts.length, tailHash: ReceiptChain.hashOf(receipts.at(-1)!.payload) };
  assert.equal(AuditPacks.verify(pack, undefined, expected).ok, true);
  // 尾截断：无摘要时链自洽，有摘要必须红（这是 verifyAuditPack 第三参的存在理由）。
  const truncated = { ...pack, receipts: receipts.slice(0, -1) };
  const withExpected = AuditPacks.verify(truncated, undefined, expected);
  assert.equal(withExpected.ok, false);
  assert.ok(withExpected.problems.some((problem) => problem.code === 'EXPECTED_MISMATCH'));
});
