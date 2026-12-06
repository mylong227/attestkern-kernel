/**
 * 上下文融合域覆盖率补测（wave3）：混合排序 / 观测压缩 / 种子与层化图融合。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { IndexedCorpus } from '../../../../src/kernel/context/contextEngine.ts';
import type { SymbolNode } from '../../../../src/kernel/context/repoMap/repoMap.ts';
import { HybridRanker } from '../../../../src/kernel/context/hybridRanker.ts';
import { ObservationCompressor } from '../../../../src/kernel/context/observationCompressor.ts';
import { RecallKnobs } from '../../../../src/kernel/context/recallKnobs.ts';
import { LayeredGraphFusion } from '../../../../src/kernel/context/queryStages/layeredGraphFusion.ts';
import { SeedFusion } from '../../../../src/kernel/context/queryStages/seedFusion.ts';

const symbol = (file: string, line: number, name: string): SymbolNode => ({
  file,
  line,
  kind: 'method' as never,
  name,
  signature: `fn ${name}()`,
});

const corpusOf = (symbols: readonly SymbolNode[]): IndexedCorpus =>
  ({
    root: '/ws',
    morph: true,
    symbols,
    files: [...new Set(symbols.map((item) => item.file))].map((rel) => ({ rel, tokens: 10 })),
    symbolIndex: {} as never,
    fileIndex: {} as never,
    symbolSpectra: symbols.map(() => ({ values: new Array<number>(257).fill(0.1) })),
    codeGraph: { n: 0, adj: [] },
    fileText: new Map([['a.ts', 'export const a = 1;'], ['b.ts', 'export const b = 2;']]),
    truncated: false,
    skippedLargeFiles: 0,
  }) as unknown as IndexedCorpus;

test('hybrid-ranker：三路融合/符号映射/chunk/BM25 保护位/图异常 fail-closed', () => {
  const corpus = corpusOf([symbol('a.ts', 1, 'a'), symbol('b.ts', 1, 'b')]);
  const ranker = new HybridRanker();
  const ranked = ranker.rank({
    root: '/ws',
    corpus,
    knobs: new RecallKnobs({ fileK: 3, symK: 2, mergeSymbols: true, chunkRecall: true, bm25Floor: 1 }),
    bm25SymIds: ['sym:0'],
    bm25FileIds: ['file:b.ts', 'file:a.ts'],
    semanticHits: [
      { id: 'sym:1', score: 1 },
      { id: 'file:a.ts', score: 0.9 },
      { id: 'chunk:0', score: 0.8 },
      { id: 'other:9', score: 0.7 },
    ],
  });
  assert.ok(ranked.files.length <= 3);
  assert.equal(ranked.files[0], 'b.ts', 'BM25 保护位钉在首位');
  assert.ok(ranked.allFiles.includes('a.ts'));
  assert.ok(ranked.symbols.length <= 2);
  assert.ok(ranked.symbols.every((entry) => entry !== undefined));

  const noMerge = ranker.rank({
    root: '/ws',
    corpus,
    knobs: new RecallKnobs({ fileK: 2, symK: 1, mergeSymbols: false, chunkRecall: false, bm25Floor: 0 }),
    bm25SymIds: [],
    bm25FileIds: ['file:a.ts'],
    semanticHits: [{ id: 'sym:1', score: 1 }],
  });
  assert.deepEqual(noMerge.files, ['a.ts']);
  assert.deepEqual(noMerge.symbols.map((entry) => entry.name), ['b']);

  // 图异常：坏 corpus 使 getGraphSignal 抛错 ⇒ 第四路被跳过而不是整次排序失败。
  const graph = ranker.rank({
    root: '/ws',
    corpus,
    knobs: new RecallKnobs({ fileK: 2, symK: 1, mergeSymbols: false, chunkRecall: false, graphSignal: true, graphWeight: 1 }),
    bm25SymIds: ['sym:0'],
    bm25FileIds: ['file:a.ts'],
    semanticHits: [{ id: 'sym:1', score: 1 }],
  });
  assert.ok(Array.isArray(graph.files));
});

test('observation-compressor：短文本原样；长文本错误优先 + 头尾 + 省略标记；字符预算截断', () => {
  assert.equal(ObservationCompressor.preview('short output'), 'short output');
  assert.equal(ObservationCompressor.preview('x'.repeat(300), { maxLines: 10, maxChars: 1000 }), 'x'.repeat(300));
  const lines = Array.from({ length: 100 }, (_v, index) => `line ${String(index + 1)} ${'x'.repeat(80)}`);
  lines.splice(50, 0, 'ERROR: boom');
  const preview = ObservationCompressor.preview(lines.join('\n'), { maxLines: 20, maxChars: 4000 });
  assert.match(preview, /ERROR: boom/u);
  assert.match(preview, /省略/u);
  assert.match(preview, /line 1/u);
  assert.match(preview, /line 9\d/u);
  const tiny = ObservationCompressor.preview(lines.join('\n'), { maxLines: 20, maxChars: 256 });
  assert.match(tiny, /预览截断/u);
  assert.ok(tiny.length < lines.join('\n').length);
  const ansi = ObservationCompressor.preview(`\u001b[31mred\u001b[0m ${'x'.repeat(5000)}`, {
    maxLines: 5,
    maxChars: 300,
  });
  assert.doesNotMatch(ansi, /\u001b/u);
});

test('seed-fusion：无频谱/有频谱/零分/BM25 空集都产出确定种子', () => {
  const empty = SeedFusion.fuse({ symbolSpectra: [] }, 'query', { symK: 3 }, [{ id: 0, score: 2 }]);
  assert.deepEqual([...empty.symIdSet], [0]);
  assert.equal(empty.seed.get(0), 0.6);

  const corpus = {
    symbolSpectra: [
      { values: new Array<number>(257).fill(0.1) },
      { values: new Array<number>(257).fill(0.1) },
      undefined as unknown as { values: number[] },
    ],
  };
  const fused = SeedFusion.fuse(corpus as never, 'query', { symK: 2 }, []);
  assert.ok(fused.symIdSet.size >= 1);
  const zero = SeedFusion.fuse({ symbolSpectra: [] }, 'query', { symK: 1 }, [{ id: 1, score: 0 }]);
  assert.deepEqual([...zero.symIdSet], [1]);
  assert.equal(zero.seed.get(1), undefined, '零分 BM25 不产生种子权重');
});

test('layered-graph-fusion：语料图缓存/扩散归一化/符号并集补充', () => {
  const corpus = {
    symbols: [symbol('a.ts', 1, 'a'), symbol('a.ts', 2, 'b')],
    fileText: new Map([['a.ts', 'export const a = () => 1;\nexport const b = () => a();']]),
  };
  const first = LayeredGraphFusion.layeredGraph(corpus);
  const second = LayeredGraphFusion.layeredGraph(corpus);
  assert.equal(first, second, '同语料实例必须复用缓存');
  const symIdSet = new Set<number>();
  const scores = LayeredGraphFusion.fuse(corpus, new Map([[0, 1]]), symIdSet);
  assert.ok(symIdSet.size >= 1);
  assert.ok(scores.size >= 1);
  assert.ok([...scores.values()].every((value) => value > 0 && value <= 1));
});
