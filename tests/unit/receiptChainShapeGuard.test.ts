/**
 * 回执存档的结构守卫（2026-12-11 CR）。
 *
 * 现场缺陷：`receiptChain` 三处 `JSON.parse(...) as ActionReceipt` 无形状校验——
 * 合法 JSON 但缺 `payload` 的残行会以裸 `TypeError` 穿出（违反「问题码机读」）。
 * 现在结构不合即 `STORAGE_CORRUPT`，且拒绝在坏链上续写。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ReceiptChain } from '../../src/kernel/receipts/receiptChain.ts';
import { ErrorCode, AttestError } from '../../src/contracts/errors/attestError.ts';

const archiveOf = (line: string): { root: string; file: string } => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-receipt-shape-'));
  const file = join(root, 'receipts.jsonl');
  writeFileSync(file, `${line}\n`);
  return { root, file };
};

test('合法 JSON 但缺 payload ⇒ STORAGE_CORRUPT（不是裸 TypeError）', () => {
  const { root, file } = archiveOf(JSON.stringify({ foo: 1 }));
  try {
    assert.throws(
      () => new ReceiptChain({ issuerId: 'issuer', previousPath: file }),
      (error: unknown) =>
        error instanceof AttestError && error.code === ErrorCode.STORAGE_CORRUPT,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('payload 存在但字段类型非法 ⇒ STORAGE_CORRUPT', () => {
  const broken = { payload: { receiptId: 1, seq: 'x' }, signature: null, anchors: [] };
  const { root, file } = archiveOf(JSON.stringify(broken));
  try {
    assert.throws(
      () => new ReceiptChain({ issuerId: 'issuer', previousPath: file }),
      (error: unknown) =>
        error instanceof AttestError && error.code === ErrorCode.STORAGE_CORRUPT,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
