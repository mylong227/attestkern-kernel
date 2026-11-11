/**
 * 补丁应用器的行尾继承判据（2026-11-11 审计 P2）。
 *
 * 复现：Windows 上 `core.autocrlf=true` 检出（文件是 CRLF），模型给的补丁是 LF。
 * 上下文行取文件真实内容（带 `\r`），但 `+` 行旧实现原样推入补丁自身的 LF ⇒
 * 写回文件变成混合行尾：新增行与其余行终止符不同，后续精确编辑退化到容错匹配、
 * `git apply --check` 失败、编辑器整段重排。反向（CRLF 补丁 + LF 文件）会把 `\r` 带进 LF 文件。
 *
 * 判据：新增行必须继承目标文件的主流行尾；正文内容不得被改写。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PatchApplier } from '../../src/kernel/adapters/tool/fs/patchApplier.ts';

/** 断言整份内容只有一种行尾（除掉最后一行允许无尾行）。 */
const assertSingleEol = (content: string, eol: '\r\n' | '\n'): void => {
  const other = eol === '\r\n' ? /[^\r]\n/u : /\r\n/u;
  assert.doesNotMatch(content, other, `不得出现混合行尾：${JSON.stringify(content)}`);
};

test('PatchApplier：LF 补丁应用到 CRLF 文件，新增行继承 CRLF', () => {
  const patch = ['--- a/x', '+++ b/x', '@@ -1,2 +1,3 @@', ' a', ' b', '+new', ''].join('\n');
  const result = new PatchApplier().apply('a\r\nb\r\nc\r\n', patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.newContent, 'a\r\nb\r\nnew\r\nc\r\n');
  assertSingleEol(result.newContent ?? '', '\r\n');
});

test('PatchApplier：CRLF 补丁应用到 LF 文件，新增行不带 \\r', () => {
  const patch = ['--- a/x', '+++ b/x', '@@ -1,2 +1,3 @@', ' a', ' b', '+new', ''].join('\r\n');
  const result = new PatchApplier().apply('a\nb\nc\n', patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.newContent, 'a\nb\nnew\nc\n');
  assert.doesNotMatch(result.newContent ?? '', /\r/u);
});

test('PatchApplier：纯 LF 文件 + LF 补丁行为不变（无回归）', () => {
  const patch = ['--- a/x', '+++ b/x', '@@ -1,1 +1,2 @@', ' a', '+b', ''].join('\n');
  const result = new PatchApplier().apply('a\nc\n', patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.newContent, 'a\nb\nc\n');
});

test('PatchApplier：CRLF 补丁的目标路径不带 \\r（头行行尾归一）', () => {
  const patch = ['--- a/x', '+++ b/x', '@@ -1,1 +1,2 @@', ' a', '+b', ''].join('\r\n');
  const parsed = new PatchApplier().parseFiles(patch);
  assert.equal(parsed.ok, true, parsed.ok ? '' : String(parsed.error));
  assert.deepEqual(
    parsed.ok ? parsed.files.map((file) => file.targetFile) : [],
    ['x'],
    '头行尾部的 \\r 不得进入目标路径',
  );
});

test('PatchApplier：以换行结尾的中间 hunk 不会把终止换行当成上下文行', () => {
  // 文件末尾不在 hunk 内（hunk 只覆盖前两行）——旧实现把末尾 '' 当上下文行 ⇒ 必然失败。
  const patch = ['--- a/x', '+++ b/x', '@@ -1,2 +1,3 @@', ' a', ' b', '+new', ''].join('\n');
  const result = new PatchApplier().apply('a\nb\nc\nd\n', patch);
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.equal(result.newContent, 'a\nb\nnew\nc\nd\n');
});
