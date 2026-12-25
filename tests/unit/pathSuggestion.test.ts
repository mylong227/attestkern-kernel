import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test, vi } from 'vitest';

import { PathSuggestion } from '../../src/kernel/adapters/tool/fs/pathSuggestion.ts';

/** 夹具工作区：readme.txt / src/index.js / src/lib/util.js / docs/guide.md / empty-dir/。 */
const fixture = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'path-suggest-'));
  mkdirSync(join(root, 'src', 'lib'), { recursive: true });
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'readme.txt'), 'x', 'utf8');
  writeFileSync(join(root, 'src', 'index.js'), 'x', 'utf8');
  writeFileSync(join(root, 'src', 'lib', 'util.js'), 'x', 'utf8');
  writeFileSync(join(root, 'docs', 'guide.md'), 'x', 'utf8');
  mkdirSync(join(root, 'empty-dir'), { recursive: true });
  return root;
};

describe('PathSuggestion：ENOENT 近似候选（R32 快准收敛）', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  test('文件名相似 ⇒ 给出 ≤3 条候选且排序确定', () => {
    const root = fixture();
    roots.push(root);
    const advisor = new PathSuggestion();
    const hits = advisor.suggest(root, 'redme.txt', 'file');
    assert.ok(hits.includes('readme.txt'), `应含 readme.txt：${JSON.stringify(hits)}`);
    assert.ok(hits.length <= 3);
    // 确定性：同输入两次调用逐字节一致。
    assert.deepEqual(advisor.suggest(root, 'redme.txt', 'file'), hits);
  });

  test('不同根目录隔离，过期或超过 8 个根时重新读取目录', () => {
    const root = fixture();
    roots.push(root);
    const advisor = new PathSuggestion();
    const list = (dir: string) => advisor.suggest(dir, 'redme.txt', 'file');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      assert.ok(list(root).includes('readme.txt'));
      const empty = join(root, 'empty-dir');
      assert.deepEqual(list(empty), []);
      writeFileSync(join(empty, 'readme.txt'), 'new');
      assert.deepEqual(list(empty), []);
      vi.advanceTimersByTime(30_000);
      assert.ok(list(empty).includes('readme.txt'));
      const next = join(root, 'next');
      mkdirSync(next);
      assert.deepEqual(list(next), []);
      writeFileSync(join(next, 'readme.txt'), 'updated');
      for (let index = 0; index < 8; index += 1) {
        const dir = join(root, String(index));
        mkdirSync(dir);
        assert.deepEqual(list(dir), []);
        if (index === 6) assert.deepEqual(list(next), []);
      }
      assert.ok(list(next).includes('readme.txt'));
    } finally {
      vi.useRealTimers();
    }
  });

  test('annotate：有候选时追加文案，无候选时原样返回', () => {
    const root = fixture();
    roots.push(root);
    const base = '文件不存在: redme.txt（工作区内没有这个文件）。';
    const annotated = new PathSuggestion().annotate(base, root, 'redme.txt', 'file');
    assert.ok(annotated.startsWith(base), '原文案必须保留为前缀');
    assert.ok(annotated.includes('readme.txt'));
    assert.ok(annotated.includes('近似路径候选'));
    assert.equal(new PathSuggestion().annotate(base, root, 'zzzzzzzzzz.qqq', 'file'), base);
  });

  test('dir 类型只回目录、file 类型只回文件', () => {
    const root = fixture();
    roots.push(root);
    const advisor = new PathSuggestion();
    for (const hit of advisor.suggest(root, 'src/lib', 'dir')) {
      assert.ok(hit.endsWith('/') === false && !hit.includes('.'), `dir 候选应为目录：${String(hit)}`);
    }
    for (const hit of advisor.suggest(root, 'empty-dir', 'dir')) {
      assert.ok(hit.includes('empty-dir') || hit.includes('docs'), `dir 候选合理：${String(hit)}`);
    }
  });

  test('跳过 node_modules/.git/dist 噪声目录', () => {
    const root = fixture();
    roots.push(root);
    mkdirSync(join(root, 'node_modules', 'somepkg'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'somepkg', 'redme.txt'), 'x', 'utf8');
    const hits = new PathSuggestion().suggest(root, 'node_modules/redme.txt', 'file');
    assert.ok(hits.every((hit) => !hit.startsWith('node_modules/')), `候选不得来自噪声目录：${JSON.stringify(hits)}`);
  });

  test('空工作区/空路径 ⇒ 无候选不抛错', () => {
    const empty = mkdtempSync(join(tmpdir(), 'path-suggest-empty-'));
    roots.push(empty);
    const advisor = new PathSuggestion();
    assert.deepEqual(advisor.suggest(empty, 'anything.txt', 'file'), []);
    assert.deepEqual(advisor.suggest('.', '', 'file'), []);
  });
});
