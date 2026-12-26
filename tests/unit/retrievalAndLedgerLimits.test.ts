/** 检索条数上界与记账键大小写归一（2026-11-07 审计 P1-32/P1-35 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RetrievalLimits } from '../../src/kernel/adapters/tool/memory/retrievalLimits.ts';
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

test('FileContentLedger：shell 改动失效在 Windows 大小写/分隔符混合下也命中（2026-11-11 审计 P2）', () => {
  const ledger = new FileContentLedger();
  const root = process.platform === 'win32' ? 'D:\\Proj\\Sub' : '/proj/sub';
  const file = process.platform === 'win32' ? 'D:\\Proj\\Sub\\src\\A.TXT' : '/proj/sub/src/A.TXT';
  ledger.observe(file, 'before', 'sess-1');
  ledger.observe(file, 'before');
  // 命令里的相对路径用正斜杠（模型常见写法）且大小写不同。
  const command = process.platform === 'win32' ? 'echo x >> src/a.txt' : 'echo x >> src/A.TXT';
  const forgotten = ledger.forgetMentionedIn(command, root);
  assert.equal(forgotten, 1, '被 shell 改到的文件必须从账本失效（否则陈旧读守卫在 Windows 恒不生效）');
  assert.equal(ledger.changedSince(file, 'before'), false, '记录已清 ⇒ 不再判「已变」');
});
