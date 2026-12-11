/**
 * 覆盖补收口（批次 400b）：`context/codeReferenceGraph.ts` 残余分支。
 *
 * 基线（rows11）：0 语句 / 10 分支。补的是：fileText 有文无符号（跳过）、同文件引用
 * 不建边、df 超稀疏上限不建边、seed/邻居下标越界、中心性缺项与同文件多邻居。
 * `addEdge(a===b)` 与 df/score 的类型兜底按构造不变量删除。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { GraphSignal } from '../../../../src/kernel/context/codeReferenceGraph/graphSignal.ts';
import { CodeReferenceGraph } from '../../../../src/kernel/context/codeReferenceGraph.ts';
import type { IndexedCorpus } from '../../../../src/kernel/context/contextEngine.ts';

interface SymbolLike {
  readonly file: string;
  readonly line: number;
  readonly kind: 'function' | 'const';
  readonly name: string;
  readonly signature: string;
}

const symbolOf = (file: string, name: string): SymbolLike => ({
  file,
  line: 1,
  kind: 'const',
  name,
  signature: `const ${name}`,
});

const corpusOf = (symbols: readonly SymbolLike[], fileText: ReadonlyMap<string, string>): IndexedCorpus =>
  ({
    root: 'fake-400b',
    morph: true,
    symbols,
    files: [],
    symbolIndex: {},
    fileIndex: {},
    symbolSpectra: [],
    fileText,
    codeGraph: { n: 0, adj: [] },
  }) as unknown as IndexedCorpus;

test('稀疏图：有文无符号跳过、同文件引用跳过、df 超上限跳过', () => {
  CodeReferenceGraph.clearGraphSignal('fake-400b');
  const sharedSymbols = Array.from({ length: 5 }, (_unused, index) =>
    symbolOf(`c${String(index)}.ts`, 'shared'),
  );
  const symbols = [symbolOf('d.ts', 'alpha'), symbolOf('d.ts', 'beta'), ...sharedSymbols];
  const fileText = new Map<string, string>([
    ['orphan.ts', 'alpha 有文无符号'],
    ['d.ts', 'alpha beta'],
    ...sharedSymbols.map((_entry, index) => [`c${String(index)}.ts`, 'shared'] as const),
  ]);
  const sig = CodeReferenceGraph.getGraphSignal('fake-400b', corpusOf(symbols, fileText));
  // df=5 > MAX_DF_FOR_EDGE ⇒ shared 不连边；d.ts 内部互引也不连边。
  assert.equal(sig.edgeCount, 0);
});

test('邻域路由：seed 下标越界时静默跳过（fail-closed）', () => {
  CodeReferenceGraph.clearGraphSignal('fake-400b');
  const corpus = corpusOf([symbolOf('a.ts', 'alpha')], new Map([['a.ts', 'alpha']]));
  const sig = CodeReferenceGraph.getGraphSignal('fake-400b', corpus);
  assert.deepEqual(CodeReferenceGraph.graphNeighborFileRoute(corpus, [99], sig), []);
});

test('邻域路由：邻居下标越界、中心性缺项、同文件多邻居都按序收敛', () => {
  const symbols = [
    symbolOf('a.ts', 'seed'),
    symbolOf('b.ts', 'one'),
    symbolOf('b.ts', 'two'),
    symbolOf('c.ts', 'three'),
  ];
  const corpus = corpusOf(symbols, new Map());
  const sig = {
    graph: { n: 4, adj: [[[1, 1], [2, 1], [3, 1], [9, 1]], [], [], []] },
    edgeCount: 4,
    fileCentrality: new Map([['b.ts', 0.8]]),
  } as unknown as GraphSignal;
  const route = CodeReferenceGraph.graphNeighborFileRoute(corpus, [0], sig);
  assert.deepEqual(route, ['file:b.ts', 'file:c.ts']);
});
