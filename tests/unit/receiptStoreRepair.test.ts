/**
 * 回执存档的自愈与 tombstone 语义（2026-12-05 CR P1）。
 *
 * 旧启动顺序：`ReceiptStore.inspect`（逐行 JSON.parse）先于 `ReceiptChain` 构造（自愈在构造函数里）
 * ⇒ 掉电留下的半截尾行让巡检先抛错，自愈永远轮不到；即便自愈写出 tombstone，巡检/流式复核
 * 也会把它当业务回执解析，导致「自愈过的存档反而永久拒绝启动」。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { ReceiptStore } from '../../src/kernel/bootstrap/receiptPersistence/receiptStore.ts';
import { DurableJsonlAppender } from '../../src/kernel/util/durableJsonlAppender.ts';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

const receiptLine = (seq: number): string =>
  JSON.stringify({
    payload: {
      receiptId: `r-${String(seq)}`,
      issuerId: 'issuer-repair',
      sessionId: 's',
      seq,
      timestamp: '2026-12-06T00:00:00.000Z',
      previousReceiptHash: '0'.repeat(64),
      action: { kind: 'tool_call', toolName: 'probe', argsDigest: 'd', ok: true },
    },
    signature: null,
    anchors: [],
  });

test('tombstone 行被跳过：不计数、不当业务回执解析', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-receipt-repair-'));
  dirs.push(dir);
  const path = join(dir, 'receipts.jsonl');
  writeFileSync(
    path,
    `${receiptLine(1)}\n${JSON.stringify({ kind: DurableJsonlAppender.TOMBSTONE_KIND, at: 'x', bytes: 3 })}\n`,
    'utf8',
  );
  const inspected = ReceiptStore.inspect(path);
  assert.equal(inspected.count, 1);
  assert.equal(inspected.hasSigned, false);
  let seen = 0;
  ReceiptStore.forEach(path, () => { seen += 1; });
  assert.equal(seen, 1);
});

test('repair 自愈半截尾行：读取前把存档修成「行完整 + tombstone」', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-receipt-repair-'));
  dirs.push(dir);
  const path = join(dir, 'receipts.jsonl');
  writeFileSync(path, `${receiptLine(1)}\n{"payload":`, 'utf8');
  // 未修复前：半截行让逐行解析失败（旧启动顺序正是在这里砖死）。
  assert.throws(() => ReceiptStore.inspect(path), /损坏|JSON/u);
  ReceiptStore.repair(path);
  const lines = readFileSync(path, 'utf8').split(/\r?\n/u).filter((line) => line.trim() !== '');
  assert.equal(lines.length, 2, '一条回执 + 一条 tombstone');
  assert.equal(DurableJsonlAppender.isTombstone(lines[1] ?? ''), true);
  assert.equal(ReceiptStore.inspect(path).count, 1, '自愈后仍能读出业务回执');
});
