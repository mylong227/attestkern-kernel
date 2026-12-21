/**
 * 语料增量重建 ≡ 全量重建（2026-11-08 审计补判据）。
 *
 * `corpusFileParser.ts` 的 JSDoc 声称本文件以「增量结果 ≡ 全量结果」逐位对拍钉住——
 * 该文件此前并不存在（纸面判据）。这里用真实临时语料兑现承诺：
 *  - 只改一个文件 ⇒ 增量器重新解析 1 个、解析产物复用其余文件；
 *  - 增量语料的文件表 / 符号表 / 检索结果与全量 `indexCorpus` 一致；
 *  - 无变更时直接复用旧语料对象（身份不变，下游缓存不必失效）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'vitest';

import { ContextEngine, type IndexedCorpus } from '../../src/kernel/context/contextEngine.ts';
import { CorpusFileParser } from '../../src/kernel/context/corpusFileParser.ts';
import { CorpusIncrementalUpdater } from '../../src/kernel/context/corpusIncrementalUpdater.ts';
import type { CorpusFileArtifact } from '../../src/kernel/context/corpusFileArtifact.ts';

const ALPHA = [
  'export class Alpha {',
  '  public run(): number {',
  '    return 1;',
  '  }',
  '}',
  'export const ANSWER = 42;',
  '',
].join('\n');

const BETA_V1 = [
  'export class Beta {',
  '  public read(key: string): string {',
  '    return key.trim();',
  '  }',
  '}',
  '',
].join('\n');

const BETA_V2 = [
  'export class Beta {',
  '  public read(key: string): string {',
  '    return key.trim();',
  '  }',
  '}',
  'export class Gamma {',
  '  public write(value: string): void {',
  '    this.store.set(value);',
  '  }',
  '}',
  '',
].join('\n');

const hashesOf = (root: string, corpus: IndexedCorpus): ReadonlyMap<string, string> => {
  const hashes = new Map<string, string>();
  for (const record of corpus.files) {
    const bytes = readFileSync(join(root, record.rel));
    hashes.set(record.rel, CorpusFileParser.hashOfBytes(bytes));
  }
  return hashes;
};

const assertSameRetrieval = (left: IndexedCorpus, right: IndexedCorpus): void => {
  for (const query of ['Alpha', 'Beta', 'Gamma', 'write value', 'ANSWER']) {
    const a = ContextEngine.query(left, query);
    const b = ContextEngine.query(right, query);
    assert.equal(a.context, b.context, `查询「${query}」的上下文必须一致`);
    assert.deepEqual(a.files, b.files, `查询「${query}」的文件排序必须一致`);
    assert.deepEqual(a.symbols, b.symbols, `查询「${query}」的符号排序必须一致`);
  }
};

describe('corpus 增量 ≡ 全量（2026-11-08 审计）', () => {
  test('改一个文件后的增量语料与全量重建逐位一致', () => {
    const root = mkdtempSync(join(tmpdir(), 'attestkern-corpus-inc-'));
    try {
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(join(root, 'src', 'alpha.ts'), ALPHA, 'utf8');
      writeFileSync(join(root, 'src', 'beta.ts'), BETA_V1, 'utf8');
      const artifacts = new Map<string, CorpusFileArtifact>();
      const engine = new ContextEngine();
      const corpus = engine.indexCorpus(root, { light: true, artifactSink: artifacts });
      assert.ok(corpus.files.length >= 2);
      assert.equal(artifacts.size, corpus.files.length);

      const updater = new CorpusIncrementalUpdater({ light: true, morph: true });
      const unchanged = updater.update(root, corpus, artifacts, hashesOf(root, corpus));
      assert.ok(unchanged !== null);
      assert.equal(unchanged.reparsed, 0, '内容未变时不应重新解析');
      assert.equal(unchanged.corpus, corpus, '无变更应复用旧语料对象');

      writeFileSync(join(root, 'src', 'beta.ts'), BETA_V2, 'utf8');
      const updated = updater.update(root, corpus, artifacts, hashesOf(root, corpus));
      assert.ok(updated !== null, '文件集合未变时必须可增量');
      assert.equal(updated.reparsed, 1, '只重新解析真正变化的文件');

      const full = engine.indexCorpus(root, { light: true });
      assert.deepEqual(updated.corpus.files, full.files);
      assert.deepEqual(updated.corpus.symbols, full.symbols);
      assert.deepEqual(
        [...updated.corpus.fileText.entries()].sort(),
        [...full.fileText.entries()].sort(),
      );
      assertSameRetrieval(updated.corpus, full);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
