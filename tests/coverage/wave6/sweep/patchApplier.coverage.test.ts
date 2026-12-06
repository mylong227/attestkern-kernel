/**
 * wave6 清扫 · unified diff 应用器（`adapters/tool/fs/patchApplier.ts`）。
 *
 * 补齐既有 `patchApplierEol` / `applyPatchToolContract` 未走到的解析与应用出口：
 * 多文件段边界、`/dev/null`、无 hunk、坏 `@@` 头、缺省计数、`@@ -0,0` 新建、
 * 容错级别（行尾空白 / 行号前缀）、偏移搜索、空 hunk 的插入位置、多文件部分失败。
 *
 * 纯字符串逻辑，不落盘。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PatchApplier } from '../../../../src/kernel/adapters/tool/fs/patchApplier.ts';

/** 用换行拼补丁。 */
const patchOf = (lines: readonly string[]): string => lines.join('\n');

test('PatchApplier.parseFiles：缺 +++ / 目标为 /dev/null / 无有效 hunk 三种拒绝', () => {
  const applier = new PatchApplier();
  const missing = applier.parseFiles(patchOf(['--- a/x', '@@ -1,1 +1,1 @@', '-a']));
  assert.equal(missing.ok, false);
  assert.match(missing.ok ? '' : missing.error, /缺少 \+\+\+ 目标文件头/u);
  assert.equal(applier.apply('a', patchOf(['--- a/x', '@@ -1,1 +1,1 @@'])).ok, false);
  assert.equal(applier.applyMany(new Map(), patchOf(['--- a/x', '@@ -1,1 +1,1 @@'])).ok, false);

  const devNull = applier.parseFiles(patchOf(['--- a/x', '+++ /dev/null', '@@ -1,1 +1,1 @@']));
  assert.equal(devNull.ok, false);
  assert.match(devNull.ok ? '' : devNull.error, /\/dev\/null/u);

  const noHunk = applier.parseFiles(patchOf(['--- a/x', '+++ b/x']));
  assert.equal(noHunk.ok, false);
  assert.match(noHunk.ok ? '' : noHunk.error, /缺少有效 @@ hunk/u);
});

test('PatchApplier.parse：只取第一段；空补丁给出统一错误', () => {
  const applier = new PatchApplier();
  const multi = patchOf([
    '--- a/one',
    '+++ b/one',
    '@@ -1,1 +1,1 @@',
    '-a',
    '+A',
    '--- a/two',
    '+++ b/two',
    '@@ -1,1 +1,1 @@',
    '-b',
    '+B',
    '',
  ]);
  const first = applier.parse(multi);
  assert.equal(first.ok, true);
  assert.equal(first.ok ? first.targetFile : '', 'one');
  assert.equal(first.ok ? first.hunks.length : -1, 1);

  const empty = applier.parse('');
  assert.equal(empty.ok, false);
  assert.match(empty.ok ? '' : empty.error, /缺少 \+\+\+ 目标文件头/u);
});

test('PatchApplier：多文件段边界（--- 紧跟 +++）不会把旧文件头算进上一段 hunk', () => {
  const applier = new PatchApplier();
  const patch = patchOf([
    '--- a/one',
    '+++ b/one',
    '@@ -1,1 +1,1 @@',
    '-a',
    '+A',
    '--- a/two',
    '+++ b/two',
    '@@ -1,1 +1,1 @@',
    '-b',
    '+B',
  ]);
  const applied = applier.applyMany(
    new Map([
      ['one', 'a\n'],
      ['two', 'b\n'],
    ]),
    patch,
  );
  assert.equal(applied.ok, true, applied.ok ? '' : String(applied.error));
  assert.deepEqual(
    applied.ok ? applied.outputs : [],
    [
      { targetFile: 'one', content: 'A\n' },
      { targetFile: 'two', content: 'B\n' },
    ],
  );
});

test('PatchApplier：applyMany 缺失原文件按空文件处理（新建），失败信息带目标名', () => {
  const applier = new PatchApplier();
  const created = applier.applyMany(
    new Map(),
    patchOf(['--- a/new', '+++ b/new', '@@ -0,0 +1,2 @@', '+第一行', '+第二行', '']),
  );
  assert.equal(created.ok, true, created.ok ? '' : String(created.error));
  assert.equal(created.ok ? created.outputs[0]?.content : '', '第一行\n第二行\n');

  const failed = applier.applyMany(
    new Map([['bad', 'zzz\n']]),
    patchOf(['--- a/bad', '+++ b/bad', '@@ -1,1 +1,1 @@', '-nope', '+replace', '']),
  );
  assert.equal(failed.ok, false);
  assert.match(failed.ok ? '' : failed.error, /^bad: /u);
});

test('PatchApplier：目标路径剥 a//b/ 前缀与时间戳；/dev/null 归一为空串', () => {
  const parsed = new PatchApplier().parseFiles(
    patchOf(['--- a/x', '+++ b/dir/file.ts\t2026-01-01 00:00:00', '@@ -1,1 +1,1 @@', ' a', '']),
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ok ? parsed.files[0]?.targetFile : '', 'dir/file.ts');
});

test('PatchApplier：缺省 hunk 计数为 1；坏 @@ 头被跳过；hunk 前的游离行被忽略', () => {
  const applier = new PatchApplier();
  const withBadHeader = applier.parseFiles(
    patchOf([
      '--- a/x',
      '+++ b/x',
      '任意说明文字（无 @@ 前缀，落在 hunk 外）',
      '@@ 坏头（缺行号区间）',
      '@@ -1 +1 @@',
      '-a',
      '+A',
      '',
    ]),
  );
  assert.equal(withBadHeader.ok, true);
  const hunks = withBadHeader.ok ? withBadHeader.files[0]?.hunks ?? [] : [];
  assert.equal(hunks.length, 1, '坏 @@ 头不产生 hunk，缺省计数按 1');
  assert.equal(hunks[0]?.oldCount, 1);

  const headless = applier.parseFiles(
    patchOf(['just text', '@@ -1,1 +1,1 @@', '-a', '+A', '--- a/x', '+++ b/x', '@@ -1,1 +1,1 @@', '-a', '+A', '']),
  );
  assert.equal(headless.ok, true, '+++ 头之前的行不属于任何文件段');
  assert.equal(headless.ok ? headless.files.length : -1, 1);
});

test('PatchApplier：容错级别 —— 行尾空白差异（level 1）', () => {
  const patch = patchOf(['--- a/x', '+++ b/x', '@@ -1,2 +1,2 @@', ' a', '-b', '+B', '']);
  const result = new PatchApplier().apply('a   \nb\nc\n', patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.ok ? result.newContent : '', 'a   \nB\nc\n', '上下文行取文件真实内容');
});

test('PatchApplier：容错级别 —— 上下文带 read_file 行号前缀（level 2）', () => {
  const patch = patchOf(['--- a/x', '+++ b/x', '@@ -1,2 +1,2 @@', ' 1→alpha', '-beta', '+BETA', '']);
  const result = new PatchApplier().apply('alpha\nbeta\ngamma\n', patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.ok ? result.newContent : '', 'alpha\nBETA\ngamma\n');
});

test('PatchApplier：声明位置偏移时在 ±窗口内搜索（含负方向与越界候选）', () => {
  const applier = new PatchApplier();
  const lines = Array.from({ length: 6 }, (_, index) => `line${String(index)}`);
  const patch = patchOf(['--- a/x', '+++ b/x', '@@ -1,1 +1,1 @@', '-line3', '+LINE3', '']);
  const result = applier.apply(`${lines.join('\n')}\n`, patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.ok ? result.newContent : '', ['line0', 'line1', 'line2', 'LINE3', 'line4', 'line5', ''].join('\n'));

  const outOfWindow = applier.apply('x\n', patch);
  assert.equal(outOfWindow.ok, false);
  assert.match(outOfWindow.ok ? '' : (outOfWindow.error ?? ''), /上下文不匹配/u);
});

test('PatchApplier：空旧侧 hunk（@@ -0,0）按声明位置插入，负位置收敛到 0', () => {
  const applier = new PatchApplier();
  const patch = patchOf(['--- a/x', '+++ b/x', '@@ -0,0 +1,1 @@', '+head', '']);
  const atZero = applier.apply('body\n', patch);
  assert.equal(atZero.ok, true, atZero.ok ? '' : String(atZero.error));
  assert.equal(atZero.ok ? atZero.newContent : '', 'head\nbody\n');

  const pastEnd = applier.apply('body\n', patchOf(['--- a/x', '+++ b/x', '@@ -100,0 +101,1 @@', '+tail', '']));
  assert.equal(pastEnd.ok, true, pastEnd.ok ? '' : String(pastEnd.error));
  assert.equal(pastEnd.ok ? pastEnd.newContent : '', 'body\n\ntail');
});

test('PatchApplier：行尾继承 —— CRLF 目标 + 带 \\r 的补丁新增行只保留一个 \\r', () => {
  const patch = ['--- a/x', '+++ b/x', '@@ -1,1 +1,2 @@', ' a', '+new', ''].join('\r\n');
  const result = new PatchApplier().apply('a\r\nb\r\n', patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.ok ? result.newContent : '', 'a\r\nnew\r\nb\r\n');
});

test('PatchApplier：CRLF 行数不过半按 LF 处理（eolOf 的严格过半口径）', () => {
  const patch = patchOf(['--- a/x', '+++ b/x', '@@ -1,1 +1,2 @@', ' a', '+new', '']);
  const result = new PatchApplier().apply('a\r\nb\nc\n', patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.ok ? result.newContent : '', 'a\r\nnew\nb\nc\n');
});
