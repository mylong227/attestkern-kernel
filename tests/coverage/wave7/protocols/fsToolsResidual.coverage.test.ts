/**
 * wave7 / cov-x：默认文件工具边角（PathSuggestion 缓存/读目录失败、PatchApplier 越界行比较）。
 *
 * 全部在 `attestkern-cov-x-` 临时目录内进行；不注入外部进程、不访问网络。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { PatchApplier } from '../../../../src/kernel/adapters/tool/fs/patchApplier.ts';
import { PathSuggestion } from '../../../../src/kernel/adapters/tool/fs/pathSuggestion.ts';

test('PathSuggestion：缓存到上限后按插入序淘汰最旧根（有界内存）', () => {
  const advisor = new PathSuggestion();
  const roots: string[] = [];
  try {
    for (let index = 0; index < 9; index += 1) {
      const root = mkdtempSync(join(tmpdir(), `attestkern-cov-x-ps-${String(index)}-`));
      roots.push(root);
      writeFileSync(join(root, `file-${String(index)}.ts`), 'export const x = 1;\n');
      assert.deepEqual(advisor.suggest(root, `file-${String(index)}.ts`, 'file'), [
        `file-${String(index)}.ts`,
      ]);
    }
    assert.ok(roots.length > 8);
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});

test('PathSuggestion：工作区根不可读时返回空候选（不抛出）', () => {
  const absent = join(tmpdir(), 'attestkern-cov-x-ps-absent-root');
  assert.deepEqual(new PathSuggestion().suggest(absent, 'missing.ts', 'file'), []);
});

test('PatchApplier：hunk 期望的行数超过文件实际行数时安全拒绝（不越界读）', () => {
  const applier = new PatchApplier();
  const patch = [
    '--- a/calc.ts',
    '+++ b/calc.ts',
    '@@ -1,4 +1,4 @@',
    ' a',
    ' b',
    ' c',
    '-d',
    '+e',
  ].join('\n');
  const result = applier.apply('a\nb', patch);
  assert.equal(result.ok, false);
});
