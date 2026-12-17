/**
 * CR4（R4/p17-3 / R4/p18-6）：unified diff 文件头按 **hunk 计数状态机** 解析，并且能解
 * git 的 C 引号路径。
 *
 * 旧实现按行前缀扫 `+++ `/`--- `：hunk 里新增行 `++ x` 在补丁里正是 `+++ x`，与文件头逐字
 * 相同 ⇒ 凭空多出一个「目标文件」，写盘侧静默写错目标、审批侧看到不存在的路径。
 * 中文/特殊字符路径被 git 写成 `"b/\344\270\255..."` 时旧实现不解码 ⇒ 新文件补丁落到非法路径。
 *
 * 判据全部走**公开入口**：`UnifiedDiffTargets.addedOf/removedOf/filesOf` 与
 * `PatchApplier.parseFiles/applyMany`（审批侧与写盘侧是同一份实现）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PatchApplier } from '../../src/kernel/adapters/tool/fs/patchApplier.ts';
import { UnifiedDiffTargets } from '../../src/kernel/util/unifiedDiffTargets.ts';

const applier = new PatchApplier();

test('带引号路径兼容 C 转义，hunk 内缺行尾标记不消耗计数，非法行结束当前 hunk', () => {
  assert.equal(UnifiedDiffTargets.pathOfHeader('+++ "b/a\\tb\\qc\\7"'), 'a\tbqc\x07');
  assert.equal(UnifiedDiffTargets.pathOfHeader('+++ "b/a\\'), 'a\\');
  const files = UnifiedDiffTargets.filesOf([
    '+++ b/a', '@@ -1 +1 @@', '-old', '\\ No newline at end of file', '+new',
    '@@ -2 +2 @@', 'invalid', '+++ b/b', '',
  ].join('\n'));
  assert.deepEqual(files.map((file) => file.targetFile), ['a', 'b']);
  assert.deepEqual(files[0]?.hunks[0]?.lines, ['-old', '\\ No newline at end of file', '+new']);
});

/** 多行补丁文本（以 `\n` 结尾，与 git diff 形态一致）。 */
const patchOf = (...lines: readonly string[]): string => `${lines.join('\n')}\n`;

test('CR4/p17-3：hunk 内容行 `+++ x` 不再被当成新文件头（审批目标 == 写盘目标）', () => {
  const patch = patchOf(
    '--- a/file.txt',
    '+++ b/file.txt',
    '@@ -1,1 +1,2 @@',
    ' keep',
    '+++ not-a-header',
  );
  assert.deepEqual(UnifiedDiffTargets.addedOf(patch), ['file.txt']);
  const applied = applier.apply('keep\n', patch);
  assert.equal(applied.ok, true);
  if (applied.ok) {
    assert.equal(applied.targetFile, 'file.txt');
    assert.equal(applied.newContent, 'keep\n++ not-a-header\n');
  }
});

test('CR4/p17-3：hunk 删除行 `--- x` 不再被当成新文件头（也不影响旧侧目标）', () => {
  const patch = patchOf(
    '--- a/file.txt',
    '+++ b/file.txt',
    '@@ -1,2 +1,1 @@',
    '--- removed line starting with two dashes',
    ' keep',
  );
  assert.deepEqual(UnifiedDiffTargets.addedOf(patch), ['file.txt']);
  assert.deepEqual(UnifiedDiffTargets.removedOf(patch), ['file.txt']);
  const applied = applier.apply('-- removed line starting with two dashes\nkeep\n', patch);
  assert.equal(applied.ok, true);
  if (applied.ok) {
    assert.equal(applied.newContent, 'keep\n');
  }
});

test('CR4/p17-3：多文件补丁仍逐段识别（段边界由计数耗尽后的 `---`/`+++` 对确认）', () => {
  const patch =
    patchOf('--- a/a.ts', '+++ b/a.ts', '@@ -1,1 +1,1 @@', '-old', '+new') +
    patchOf('--- a/b.ts', '+++ b/b.ts', '@@ -1,1 +1,1 @@', '-one', '+two');
  assert.deepEqual(UnifiedDiffTargets.addedOf(patch), ['a.ts', 'b.ts']);
  const parsed = applier.parseFiles(patch);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.files.map((file) => file.targetFile), ['a.ts', 'b.ts']);
  }
  const applied = applier.applyMany(new Map([['a.ts', 'old\n'], ['b.ts', 'one\n']]), patch);
  assert.equal(applied.ok, true);
  if (applied.ok) {
    assert.deepEqual(
      applied.outputs.map((output) => [output.targetFile, output.content]),
      [['a.ts', 'new\n'], ['b.ts', 'two\n']],
    );
  }
});

test('CR4/p18-6：git C 引号路径（八进制 UTF-8）解成中文目标，新文件补丁落到正确路径', () => {
  const quoted = '"b/\\344\\270\\255\\346\\226\\207.ts"';
  const patch = patchOf('--- /dev/null', `+++ ${quoted}`, '@@ -0,0 +1,2 @@', '+第一行', '+第二行');
  assert.deepEqual(UnifiedDiffTargets.addedOf(patch), ['中文.ts']);
  const applied = applier.applyMany(new Map(), patch);
  assert.equal(applied.ok, true);
  if (applied.ok) {
    assert.deepEqual(
      applied.outputs.map((output) => [output.targetFile, output.content]),
      [['中文.ts', '第一行\n第二行\n']],
    );
  }
});

test('CR4/p18-6：引号内直接是中文/空格路径同样解码（C 引号不必带八进制转义）', () => {
  assert.equal(UnifiedDiffTargets.pathOfHeader('+++ "b/中文 文件.ts"'), '中文 文件.ts');
  assert.equal(UnifiedDiffTargets.pathOfHeader('+++ "a/old.ts"\t2026-12-12'), 'old.ts');
  assert.equal(UnifiedDiffTargets.pathOfHeader('+++ b/plain.ts\t2026-12-12 10:00:00'), 'plain.ts');
  assert.equal(UnifiedDiffTargets.pathOfHeader('+++ /dev/null'), '');
});

test('CR4/p17-3：没有 `@@` 的文件段仍被识别（缺 hunk 由 parseFiles 拒绝，审批不漏看目标）', () => {
  const patch = patchOf('--- a/x.ts', '+++ b/x.ts');
  assert.deepEqual(UnifiedDiffTargets.addedOf(patch), ['x.ts']);
  const parsed = applier.parseFiles(patch);
  assert.equal(parsed.ok, false);
  if (!parsed.ok) {
    assert.ok(parsed.error.includes('缺少有效 @@ hunk'), parsed.error);
  }
});
