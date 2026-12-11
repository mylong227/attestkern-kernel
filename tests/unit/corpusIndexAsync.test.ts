/**
 * 语料异步索引 ≡ 同步索引（2026-11-08 审计补判据）。
 *
 * `contextEngine.ts` / `corpusIndexCache.ts` 的注释曾引用本文件作为「可让出路径与
 * 同步路径逐位相同」的判据，但文件不存在（纸面判据）。这里用真实临时语料兑现：
 *  - `indexCorpusAsync` 与 `indexCorpus` 的文件表 / 符号表 / 检索结果一致；
 *  - `CorpusIndexCache.getAsync` 冷启动结果与同步 `get` 一致，第二次调用命中同一对象。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'vitest';

import { ContextEngine, type IndexedCorpus } from '../../src/kernel/context/contextEngine.ts';
import { CorpusIndexCache } from '../../src/kernel/context/corpusIndexCache.ts';

const FILES: Readonly<Record<string, string>> = {
  'src/alpha.ts': [
    'export class Alpha {',
    '  public run(): number {',
    '    return 1;',
    '  }',
    '}',
    'export const ANSWER = 42;',
    '',
  ].join('\n'),
  'src/beta.ts': [
    'export class Beta {',
    '  public read(key: string): string {',
    '    return key.trim();',
    '  }',
    '}',
    '',
  ].join('\n'),
  'src/gamma.ts': [
    'export interface Gamma {',
    '  readonly value: string;',
    '}',
    'export const makeGamma = (value: string): Gamma => ({ value });',
    '',
  ].join('\n'),
};

const buildRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-corpus-async-'));
  for (const [rel, text] of Object.entries(FILES)) {
    const absolute = join(root, rel);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, text, 'utf8');
  }
  return root;
};

const assertSameRetrieval = (left: IndexedCorpus, right: IndexedCorpus): void => {
  for (const query of ['Alpha', 'Beta', 'Gamma', 'make gamma', 'ANSWER']) {
    const a = ContextEngine.query(left, query);
    const b = ContextEngine.query(right, query);
    assert.equal(a.context, b.context, `查询「${query}」的上下文必须一致`);
    assert.deepEqual(a.files, b.files);
    assert.deepEqual(a.symbols, b.symbols);
  }
};

describe('corpus 异步 ≡ 同步（2026-11-08 审计）', () => {
  test('indexCorpusAsync 与 indexCorpus 产出一致', async () => {
    const root = buildRoot();
    try {
      const sync = ContextEngine.indexCorpus(root, { light: true });
      const asyncCorpus = await ContextEngine.indexCorpusAsync(root, { light: true });
      assert.deepEqual(asyncCorpus.files, sync.files);
      assert.deepEqual(asyncCorpus.symbols, sync.symbols);
      assert.deepEqual(
        [...asyncCorpus.fileText.entries()].sort(),
        [...sync.fileText.entries()].sort(),
      );
      assertSameRetrieval(asyncCorpus, sync);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('CorpusIndexCache.getAsync 冷启动等价于同步 get，且第二次命中缓存', async () => {
    const root = buildRoot();
    const asyncCache = new CorpusIndexCache({ watch: false, idleMs: 0 });
    const syncCache = new CorpusIndexCache({ watch: false, idleMs: 0 });
    try {
      const first = await asyncCache.getAsync(root);
      assert.ok(first !== null, '冷启动应返回语料');
      const second = await asyncCache.getAsync(root);
      assert.equal(second, first, '第二次调用必须复用缓存对象');
      const stats = asyncCache.stats();
      assert.equal(stats.misses, 1);
      assert.equal(stats.hits, 1);

      const cold = syncCache.get(root);
      assert.equal(cold, null, '同步 get 冷启动 fail-closed 返回 null，同时后台预热');
      await new Promise<void>((resolve) => setImmediate(resolve));
      const warmed = syncCache.get(root);
      assert.ok(warmed !== null, '后台预热完成后同步 get 应返回语料');
      assertSameRetrieval(first, warmed);
      assert.deepEqual(first.files, warmed.files);
      assert.deepEqual(first.symbols, warmed.symbols);
    } finally {
      asyncCache.dispose();
      syncCache.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
