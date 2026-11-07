/** 检索条数上界与记账键大小写归一（2026-11-07 审计 P1-32/P1-35 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RetrievalLimits } from '../../src/kernel/util/retrievalLimits.ts';
import { FileContentLedger } from '../../src/kernel/adapters/tool/fs/fileContentLedger.ts';

test('RetrievalLimits：limit 只有下限无上界的缺口已补', () => {
  assert.equal(RetrievalLimits.clampK(100_000, 5), 50);
  assert.equal(RetrievalLimits.clampK(-3, 5), 1);
  assert.equal(RetrievalLimits.clampK(3.9, 5), 3);
  assert.equal(RetrievalLimits.clampK('nope', 7), 7);
  assert.equal(RetrievalLimits.clampK(Number.NaN, 7), 7);
});

test('FileContentLedger：Windows 上大小写变体命同一条基线', () => {
  const ledger = new FileContentLedger();
  const path = process.platform === 'win32' ? 'C:\\Work\\A.TXT' : '/work/A.TXT';
  ledger.observe(path, 'content');
  const variant = process.platform === 'win32' ? 'c:\\work\\a.txt' : '/work/A.TXT';
  assert.equal(ledger.changedSince(variant, 'content'), false, '同一文件不得被判「已变」');
  assert.equal(ledger.changedSince(variant, 'changed'), true);
  if (process.platform === 'win32') {
    assert.equal(ledger.ownerCountOf('C:\\WORK\\a.txt'), 0, '未记 owner 时只推进全局版本');
  }
});
