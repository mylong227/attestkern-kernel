/**
 * 覆盖率补测（final2 / context）：上下文层小型模块的残余分支。
 *
 * 覆盖目标：
 *  - `CachedEmbeddingPort.embed`：稀疏输入数组的 undefined 槽位按空串处理；
 *  - `CompactionToolLedger`：超长目标（>80 字符）被截断成一行；
 *  - `CorpusFileArtifactCodec.decode`：空串与非空串两侧；
 *  - `PerFileSymbolView.of`：稀疏符号表的 undefined 槽位跳过；
 *  - `DeterministicCompressor.minifyJsonBlock`：无数字字面量的 JSON 命中空匹配回退；
 *  - `FileReranker`：同分时按第一段名次稳定排序、注入索引权重全零时覆盖率为 0。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { IndexedCorpus } from '../../../../src/kernel/context/contextEngine.ts';
import { CachedEmbeddingPort } from '../../../../src/kernel/context/cachedEmbeddingPort.ts';
import { CompactionToolLedger } from '../../../../src/kernel/context/compaction/compactionToolLedger.ts';
import { CorpusFileArtifactCodec } from '../../../../src/kernel/context/corpusFileArtifactCodec.ts';
import { DeterministicCompressor } from '../../../../src/kernel/context/compaction/deterministicCompressor.ts';
import { EmbeddingContentCache } from '../../../../src/kernel/context/embeddingContentCache.ts';
import { FileRerankIndex } from '../../../../src/kernel/context/fileRerankIndex.ts';
import { FileReranker } from '../../../../src/kernel/context/fileReranker.ts';
import { PerFileSymbolView } from '../../../../src/kernel/context/queryStages/perFileSymbolView.ts';
import type { SymbolNode } from '../../../../src/kernel/context/repoMap/repoMap.ts';
import type { Embedding } from '../../../../src/contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingPort } from '../../../../src/contracts/ports/model/embedding/embeddingPort.ts';
import type { ModelMessage } from '../../../../src/contracts/ports/model/modelMessage.ts';

/** 确定性伪嵌入端口（维度 2）。 */
class StubEmbedding implements EmbeddingPort {
  public readonly dim = 2;
  public readonly calls: string[][] = [];
  public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
    this.calls.push([...texts]);
    return texts.map((text): Embedding => [text.length, 1]);
  }
}

test('CachedEmbeddingPort：稀疏文本数组按空串处理并写入缓存', async () => {
  const port = new CachedEmbeddingPort(new StubEmbedding(), new EmbeddingContentCache());
  const texts = new Array<string>(2);
  texts[1] = 'alpha';
  const vectors = await port.embed(texts);
  assert.equal(vectors.length, 2);
  assert.deepEqual(vectors[0], [0, 1]);
  assert.deepEqual(vectors[1], [5, 1]);
});

test('CompactionToolLedger：超长目标压成一行并截断', () => {
  const longPath = `src/${'deep/'.repeat(30)}file.ts`;
  const head: ModelMessage[] = [
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: longPath } }],
    },
    { role: 'tool', toolCallId: 'c1', content: 'ok' },
    { role: 'tool', content: '无 toolCallId 的结果消息' },
    { role: 'user', content: 'memo' },
  ];
  const appended = CompactionToolLedger.append('摘要', head, 10_000);
  assert.match(appended, /…/u);
  assert.ok(appended.includes('read_file'));
});

test('CorpusFileArtifactCodec：空串解码为空数组，非空串往返一致', () => {
  assert.deepEqual(CorpusFileArtifactCodec.decode(''), []);
  assert.deepEqual(CorpusFileArtifactCodec.decode('a\u0000b'), ['a', 'b']);
  assert.equal(CorpusFileArtifactCodec.encode([]), '');
});

test('PerFileSymbolView：稀疏符号表的 undefined 槽位跳过', () => {
  const sparse = new Array<SymbolNode>(3);
  sparse[1] = { file: 'a.ts', line: 1, kind: 'function', name: 'alpha', signature: 'function alpha()' };
  sparse[2] = { file: 'a.ts', line: 2, kind: 'function', name: 'beta', signature: 'function beta()' };
  const view = PerFileSymbolView.of({ symbols: sparse });
  assert.equal(view.symbolsOf('a.ts').length, 2);
  assert.equal(view.orderIndex('a.ts'), 1);
  assert.equal(view.orderIndex('missing.ts'), Number.POSITIVE_INFINITY);
  assert.deepEqual(view.symbolsOf('missing.ts'), []);
});

test('DeterministicCompressor.minifyJsonBlock：无数字字面量的 JSON 仍可紧凑化', () => {
  const compressor = new DeterministicCompressor();
  assert.equal(compressor.minifyJsonBlock('{\n  "a": "b"\n}'), '{"a":"b"}');
  assert.equal(compressor.minifyJsonBlock('not json'), 'not json');
  assert.equal(compressor.minifyJsonBlock('{ "n": 1.0 }'), '{ "n": 1.0 }', '字面量改写被无损护栏拒绝');
});

/** 受控索引：覆盖率与权重由用例指定（用于触发同分/零权重分支）。 */
class FixedRerankIndex extends FileRerankIndex {
  private readonly terms: readonly string[];
  private readonly weightValue: number;
  private readonly namesByFile: Readonly<Record<string, readonly string[]>>;
  public constructor(terms: readonly string[], weightValue: number, namesByFile: Readonly<Record<string, readonly string[]>>) {
    super();
    this.terms = terms;
    this.weightValue = weightValue;
    this.namesByFile = namesByFile;
  }
  public override contentTerms(): readonly string[] {
    return this.terms;
  }
  public override weight(): number {
    return this.weightValue;
  }
  public override nameTerms(_corpus: IndexedCorpus, rel: string): ReadonlySet<string> {
    return new Set(this.namesByFile[rel] ?? []);
  }
}

test('FileReranker：同分时按第一段名次稳定排序', () => {
  const terms = ['t1', 't2', 't3', 't4', 't5', 't6'];
  // 6 个等权词、b.ts 只覆盖 1 个 ⇒ 覆盖率 1/6；名次 2 的 1/3 + 1/6 = 名次 1 的 1/2。
  const index = new FixedRerankIndex(terms, 1, { 'a.ts': [], 'b.ts': ['t1'] });
  const result = new FileReranker(index).rerank({
    corpus: {} as IndexedCorpus,
    query: 'q',
    candidates: ['a.ts', 'b.ts'],
    fileK: 2,
  });
  assert.deepEqual(result.files, ['a.ts', 'b.ts']);
});

test('FileReranker：注入索引权重全零时覆盖率为 0（不产生 NaN）', () => {
  const index = new FixedRerankIndex(['t1'], 0, { 'a.ts': [] });
  const result = new FileReranker(index).rerank({
    corpus: {} as IndexedCorpus,
    query: 'q',
    candidates: ['a.ts'],
    fileK: 1,
  });
  assert.deepEqual(result.files, ['a.ts']);
});
