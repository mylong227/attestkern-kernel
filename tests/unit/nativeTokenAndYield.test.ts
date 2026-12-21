/**
 * 遍历/建索引两路等价判据（2026-11-08 审计补判据）。
 *
 * `corpusWalker.ts` 与 `contextEngine.ts` 的注释曾引用本文件作为「同步/可让出两路
 * 产物逐位相同」「分块 addDocuments 与一次性喂入等价」的判据，但文件不存在（纸面判据）。
 * 这里用真实目录树与真实 BM25 索引兑现：
 *  - `CorpusWalker.walk` ≡ `CorpusWalker.walkAsync`（文件表与截断/计数结果）；
 *  - 分块 `addDocuments` ≡ 一次性 `addDocuments`（索引状态与检索结果）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'vitest';

import { CorpusWalker } from '../../src/kernel/context/corpusWalker.ts';
import { Bm25Index } from '../../src/kernel/search/bm25Index.ts';

const buildTree = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-walk-'));
  const files: Readonly<Record<string, string>> = {
    'a.ts': 'export const A = 1;\n',
    'nested/b.ts': 'export class B {}\n',
    'nested/deep/c.py': 'def c():\n    pass\n',
    'node_modules/ignored.ts': 'export const NOISE = 1;\n',
    '.git/ignored.ts': 'export const NOISE = 2;\n',
  };
  for (const [rel, text] of Object.entries(files)) {
    const absolute = join(root, rel);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, text, 'utf8');
  }
  return root;
};

describe('CorpusWalker 同步 ≡ 可让出（2026-11-08 审计）', () => {
  test('同一目录树的文件表与遍历结果一致', async () => {
    const root = buildTree();
    try {
      const syncFiles: string[] = [];
      const walker = new CorpusWalker();
      const syncOutcome = walker.walk({ root, absRoot: root, out: syncFiles });
      const asyncFiles: string[] = [];
      // chunkEntries=1：强制每处理一个目录项就让出，覆盖最碎的调度路径。
      const asyncOutcome = await walker.walkAsync({ root, absRoot: root, out: asyncFiles }, {}, 1);
      assert.deepEqual(asyncFiles, syncFiles);
      assert.deepEqual(asyncOutcome, syncOutcome);
      assert.ok(syncFiles.includes('a.ts'));
      assert.ok(syncFiles.includes('nested/b.ts'));
      assert.ok(!syncFiles.some((rel) => rel.includes('node_modules')));
      assert.ok(!syncFiles.some((rel) => rel.includes('.git')));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('BM25 分块 addDocuments ≡ 一次性喂入（2026-11-08 审计）', () => {
  test('分块与一次性构建的索引状态、检索结果一致', () => {
    const docs = Array.from({ length: 40 }, (_, index) =>
      Bm25Index.tokenize(`alpha${String(index % 5)} beta gamma${String(index)}`),
    );
    const oneShot = new Bm25Index();
    oneShot.addDocuments(docs);
    const chunked = new Bm25Index();
    for (let start = 0; start < docs.length; start += 7) {
      chunked.addDocuments(docs.slice(start, start + 7));
    }
    assert.deepEqual(chunked, oneShot, '分块与一次性构建的索引状态必须逐位相同');
    for (const query of ['alpha0', 'beta', 'gamma39']) {
      assert.deepEqual(
        [...chunked.search(Bm25Index.tokenize(query), 10)],
        [...oneShot.search(Bm25Index.tokenize(query), 10)],
      );
    }
  });
});
