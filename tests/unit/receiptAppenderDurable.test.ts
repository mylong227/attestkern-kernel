/**
 * 回执追加器收敛（R4/p08-5）。
 *
 * 缺陷：`ReceiptAppender` 是零调用的第二份落盘实现（自带 `appendFile`、无 fsync、无撕裂尾行
 * 自愈），且 `flush()` 吞掉写失败（`run.catch(() => undefined)` 之后 flush 恒 resolve = 假成功）。
 *
 * 判据：落盘走 `ReceiptChain` 同款写入器（`DurableJsonlAppender`：撕裂尾行自愈可观测），
 * `flush()` 在写失败后如实 reject。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ReceiptAppender } from '../../src/kernel/bootstrap/receiptPersistence/receiptAppender.ts';
import type { ActionReceipt } from '../../src/contracts/ports/receipts/actionReceipt.ts';

const receiptOf = (id: string): ActionReceipt =>
  ({ payload: { receiptId: id }, signature: null, anchors: [] }) as unknown as ActionReceipt;

const withDir = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-receipt-appender-'));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('R4/p08-5：追加器复用共享写入器（撕裂尾行自愈 + 链序保持）', async () => {
  await withDir(async (dir) => {
    const path = join(dir, 'nested', 'receipts.jsonl');
    mkdirSync(join(dir, 'nested'), { recursive: true });
    // 模拟掉电留下的半截行（无尾换行）。
    writeFileSync(path, '{"payload":{"receiptId":"torn"}}', 'utf8');
    const appender = new ReceiptAppender(path);
    await appender.append(receiptOf('a'));
    await appender.append(receiptOf('b'));
    await appender.flush();
    const lines = readFileSync(path, 'utf8')
      .split(/\r?\n/u)
      .filter((line) => line !== '');
    assert.equal(lines.length, 3, '残行先被自愈（截断），再追加两行');
    assert.deepEqual(
      (JSON.parse(lines[0] ?? '{}') as { kind?: string }).kind,
      'torn',
      '自愈会落 tombstone（旧实现直接 appendFile，残行会与新行粘成坏行）',
    );
    assert.deepEqual(
      lines.slice(1).map((line) => (JSON.parse(line) as { payload: { receiptId: string } }).payload.receiptId),
      ['a', 'b'],
    );
  });
});

test('R4/p08-5：flush() 在写失败后如实 reject（不再假成功）', async () => {
  await withDir(async (dir) => {
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'not-a-directory', 'utf8');
    const appender = new ReceiptAppender(join(blocker, 'receipts.jsonl'));
    await assert.rejects(appender.append(receiptOf('a')));
    await assert.rejects(appender.flush(), /blocker|ENOTDIR|EEXIST|EISDIR|ENOENT/u);
  });
});
