/** 路径边界判定（2026-11-07 审计 P1-10 回归）。 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';

import { PathBoundary } from '../../src/kernel/adapters/sandbox/pathBoundary.ts';

test('PathBoundary：兄弟目录前缀不得被判为区内', () => {
  const root = join('home', 'u', 'proj');
  assert.equal(PathBoundary.contains(root, join(root, 'a.ts')), true);
  assert.equal(PathBoundary.contains(root, root), true);
  // `proj-secret` 以 `proj` 为字符串前缀，但不是子目录。
  assert.equal(PathBoundary.contains(root, join('home', 'u', 'proj-secret', 'x')), false);
  assert.equal(PathBoundary.contains(root, join(root, '..', 'other', 'x')), false);
  assert.equal(PathBoundary.contains(root, join(root, '..', 'proj2')), false);
});

test('PathBoundary：绝对路径与相对路径都按解析后判定', () => {
  const root = process.platform === 'win32' ? 'C:\\work\\proj' : '/work/proj';
  const inside = process.platform === 'win32' ? 'C:\\work\\proj\\a' : '/work/proj/a';
  const outside = process.platform === 'win32' ? 'C:\\work\\proj2\\a' : '/work/proj2/a';
  assert.equal(PathBoundary.contains(root, inside), true);
  assert.equal(PathBoundary.contains(root, outside), false);
});
