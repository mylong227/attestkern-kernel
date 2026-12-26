/**
 * attestkern-300c / util：三方合并残余分支（行尾归一 / 差分走向 / 冲突上限与截断）。
 *
 * 背景：`textThreeWayMerge` 在基线里缺 12 语句 / 8 分支。补的是
 *  - CRLF/LF 非编辑归一的两个方向；
 *  - 行级差分里「删除」与「插入」两种推进方向；
 *  - 同点插入冲突、冲突条目上限、超长片段截断。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TextThreeWayMerge } from '../../../../src/kernel/adapters/tool/fs/merge/textThreeWayMerge.ts';

test('行尾归一：base 为 CRLF、我方整体写成 LF 视为非编辑', () => {
  const result = TextThreeWayMerge.merge('a\r\nb\r\n', 'a\nb\n', 'a\r\nB\r\n');
  assert.deepEqual(result, { ok: true, content: 'a\r\nB\r\n' });
});

test('行尾归一：base 为 LF、我方整体写成 CRLF 视为非编辑', () => {
  const result = TextThreeWayMerge.merge('a\nb\n', 'a\r\nb\r\n', 'a\nB\n');
  assert.deepEqual(result, { ok: true, content: 'a\nB\n' });
});

test('差分走向：我方删除一行、对方插入一行 ⇒ 两处改动可交换', () => {
  const result = TextThreeWayMerge.merge('a\nb\nc', 'a\nc', 'a\nx\nb\nc');
  assert.deepEqual(result, { ok: true, content: 'a\nx\nc' });
});

test('追加型改动：两侧各自在尾部追加不同内容 ⇒ 冲突', () => {
  const result = TextThreeWayMerge.merge('a\nb', 'a\nb\nours', 'a\nb\ntheirs');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'conflict');
  assert.equal(result.conflicts.length, 1);
});

test('同点插入：两侧在同一 base 位置插入不同行 ⇒ 冲突', () => {
  const result = TextThreeWayMerge.merge('a\nb', 'a\nX\nb', 'a\nY\nb');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.conflicts[0]?.baseStart, 1);
});

test('冲突上限：20 个独立冲突区间最多报告 8 个', () => {
  // 奇偶行交替：偶数行保持不动，奇数行两侧各改成不同内容 ⇒ 每个奇数行一个独立冲突簇。
  const baseLines = Array.from({ length: 41 }, (_unused, index) =>
    index % 2 === 0 ? `keep-${String(index)}` : `base-${String(index)}`,
  );
  const base = baseLines.join('\n');
  const ours = baseLines.map((line, index) => (index % 2 === 0 ? line : `ours-${String(index)}`)).join('\n');
  const theirs = baseLines.map((line, index) => (index % 2 === 0 ? line : `theirs-${String(index)}`)).join('\n');
  const result = TextThreeWayMerge.merge(base, ours, theirs);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.conflicts.length, 8);
});

test('冲突片段截断：超过 600 字符的片段只回显前 600 字符 + 省略号', () => {
  const result = TextThreeWayMerge.merge('base', 'o'.repeat(700), 't'.repeat(700));
  assert.equal(result.ok, false);
  if (result.ok) return;
  const conflict = result.conflicts[0];
  assert.ok(conflict !== undefined);
  assert.equal(conflict.ours.length, 601);
  assert.equal(conflict.theirs.length, 601);
  assert.ok(conflict.ours.endsWith('…'));
  assert.ok(conflict.theirs.endsWith('…'));
});

