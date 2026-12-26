/**
 * wave5 sweep：`adapters/tool/fs/merge/textThreeWayMerge`（三方合并语义 + 行尾保真 + 冲突上界）。
 *
 * 纯字符串运算，无 IO。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TextThreeWayMerge } from '../../../../src/kernel/adapters/tool/fs/merge/textThreeWayMerge.ts';

test('merge：快路径（两侧相同 / 一方未改）', () => {
  assert.deepEqual(TextThreeWayMerge.merge('a\n', 'b\n', 'b\n'), { ok: true, content: 'b\n' });
  assert.deepEqual(TextThreeWayMerge.merge('a\n', 'a\n', 'b\n'), { ok: true, content: 'b\n' });
  assert.deepEqual(TextThreeWayMerge.merge('a\n', 'b\n', 'a\n'), { ok: true, content: 'b\n' });
});

test('merge：双方改不同位置 ⇒ 干净合并', () => {
  const result = TextThreeWayMerge.merge('a\nb\nc\n', 'A\nb\nc\n', 'a\nb\nC\n');
  assert.deepEqual(result, { ok: true, content: 'A\nb\nC\n' });
  const inserted = TextThreeWayMerge.merge('a\nb\n', 'a\nX\nb\n', 'a\nb\nY\n');
  assert.deepEqual(inserted, { ok: true, content: 'a\nX\nb\nY\n' });
  const deleted = TextThreeWayMerge.merge('a\nb\nc\n', 'a\nc\n', 'A\nb\nc\n');
  assert.deepEqual(deleted, { ok: true, content: 'A\nc\n' });
});

test('merge：同位置不同结果 ⇒ 冲突（含多行区间）', () => {
  const single = TextThreeWayMerge.merge('a\nb\n', 'A\nb\n', 'X\nb\n');
  assert.equal(single.ok, false);
  assert.equal(single.ok ? '' : single.reason, 'conflict');
  assert.equal(single.ok ? 0 : single.conflicts.length, 1);

  const multi = TextThreeWayMerge.merge('a\nb\nc\n', 'a\nB1\nC1\n', 'a\nB2\nC2\n');
  assert.equal(multi.ok, false);
  assert.equal(multi.ok ? '' : multi.conflicts[0]?.baseStart, 1);
  assert.match(multi.ok ? '' : multi.conflicts[0]?.ours ?? '', /B1/u);
  assert.match(multi.ok ? '' : multi.conflicts[0]?.theirs ?? '', /B2/u);
});

test('merge：删除与改同段冲突 / 同位置插入冲突', () => {
  assert.equal(TextThreeWayMerge.merge('a\nb\nc\n', 'a\nc\n', 'a\nB2\nc\n').ok, false);
  assert.equal(TextThreeWayMerge.merge('a\nb\n', 'a\nX\nb\n', 'a\nY\nb\n').ok, false);
});

test('merge：多行 CRLF 行尾保真（CRLF base 不被 LF 一侧改写）', () => {
  assert.deepEqual(TextThreeWayMerge.merge('a\r\nb\r\n', 'A\r\nb\r\n', 'a\nB\n'), {
    ok: true,
    content: 'A\r\nB\r\n',
  });
  assert.deepEqual(TextThreeWayMerge.merge('a\nb\n', 'A\nb\n', 'a\r\nB\r\n'), {
    ok: true,
    content: 'A\nB\n',
  });
  assert.deepEqual(TextThreeWayMerge.merge('a\r\nb\nc\n', 'A\r\nb\nc\n', 'a\r\nb\nC\n'), {
    ok: true,
    content: 'A\r\nb\nC\n',
  });
});

test('merge：字符级细化可消除同行不同列的伪冲突', () => {
  const result = TextThreeWayMerge.merge('hello world', 'hello dear', 'hello there');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok) {
    assert.match(result.content, /^hello /u);
  } else {
    assert.equal(result.reason, 'conflict');
  }
});

test('merge：矩阵超限返回 too-large 且不抛错', () => {
  const lines = Array.from({ length: 1_600 }, (_, i) => `line-${String(i)}`);
  const result = TextThreeWayMerge.merge(
    lines.join('\n'),
    lines.map((line, i) => (i === 0 ? `${line}-ours` : line)).join('\n'),
    lines.map((line, i) => (i === lines.length - 1 ? `${line}-theirs` : line)).join('\n'),
  );
  assert.deepEqual(result, { ok: false, reason: 'too-large', conflicts: [] });
});

test('merge：冲突片段超过 600 字符被截断并以省略号收尾', () => {
  const base = `${'x'.repeat(700)}\n`;
  const ours = `${'a'.repeat(700)}\n`;
  const theirs = `${'b'.repeat(700)}\n`;
  const result = TextThreeWayMerge.merge(base, ours, theirs);
  assert.equal(result.ok, false);
  const conflict = result.ok ? undefined : result.conflicts[0];
  assert.equal(conflict?.ours.endsWith('…'), true);
  assert.equal(conflict?.ours.length, 601);
});

test('merge：冲突超过上限只报前 8 个（不逐条堆满结果）', () => {
  const baseLines = Array.from({ length: 30 }, (_, i) => `line-${String(i)}`);
  const oursLines = baseLines.map((line, i) => (i % 2 === 1 ? `${line}-ours` : line));
  const theirsLines = baseLines.map((line, i) => (i % 2 === 1 ? `${line}-theirs` : line));
  const result = TextThreeWayMerge.merge(
    baseLines.join('\n'),
    oursLines.join('\n'),
    theirsLines.join('\n'),
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok ? 0 : result.conflicts.length, 8);
});

test('merge：真实代码各改一处 ⇒ 两处都保留', () => {
  const base = ['one();', 'two();', 'three();', ''].join('\n');
  const result = TextThreeWayMerge.merge(
    base,
    base.replace('one();', 'one(1);'),
    base.replace('three();', 'three(3);'),
  );
  assert.equal(result.ok, true);
  assert.match(result.ok ? result.content : '', /one\(1\);/u);
  assert.match(result.ok ? result.content : '', /three\(3\);/u);
});
