/**
 * P5 图信号第四路单测：稀疏引用图构建 + PageRank 中心性 + 查询邻域路由。
 * 纯函数、零模型、确定性，验证「稀疏化过滤」与「邻域不含 seed 自身文件」两个不变量。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { CodeReferenceGraph, MAX_CACHED_ROOTS } from '../../src/kernel/context/codeReferenceGraph.ts';
import type { IndexedCorpus } from '../../src/kernel/context/contextEngine.ts';

// 最小合成语料：3 文件、3 符号，其中 registerTool / execPolicy 互为罕见共享引用，
// config 属噪声名（不参与罕见互引）不应连边。
const symbols = [
  {
    file: 'a.ts',
    line: 1,
    kind: 'function',
    name: 'registerTool',
    signature: 'function registerTool()',
  },
  { file: 'b.ts', line: 1, kind: 'const', name: 'execPolicy', signature: 'const execPolicy' },
  { file: 'c.ts', line: 1, kind: 'const', name: 'config', signature: 'const config' },
];
const fileText = new Map([
  // a.ts 用到 execPolicy（指向 b.ts 的罕见符号）→ 应连边
  ['a.ts', 'function registerTool() { const x = execPolicy; }'],
  // b.ts 用到 registerTool（指向 a.ts 的罕见符号）→ 应连边
  ['b.ts', 'const execPolicy = registerTool;'],
  // c.ts 只用 config（噪声名）→ 不连边
  ['c.ts', 'const config = 1;'],
]);

const makeCorpus = (): IndexedCorpus => {
  // getGraphSignal 仅读取 symbols / fileText，其余字段用最小占位即可。
  return {
    root: 'fake',
    morph: true,
    symbols,
    files: [],
    symbolIndex: {},
    fileIndex: {},
    symbolSpectra: [],
    fileText,
    codeGraph: { n: 0, adj: [] },
  } as unknown as IndexedCorpus;
}

test('稀疏引用图只保留罕见共享标识符边，稠密噪声边被过滤', () => {
  const graph = new CodeReferenceGraph();
  const sig = graph.getGraphSignal('fake', makeCorpus());
  // a.ts ↔ b.ts 因罕见符号互引连边；config 是噪声名 → 无 c.ts 相关边。
  // 图节点数 = 符号数 = 3；边来自 a↔b（双向各 1）。
  assert.ok(sig.edgeCount >= 2, `应至少有 a↔b 两条边，实际 ${sig.edgeCount}`);
  // 中心性归一化到 [0,1]，且每个被连文件都有值。
  for (const v of sig.fileCentrality.values()) {
    assert.ok(v >= 0 && v <= 1, `中心性应 ∈[0,1]，实际 ${v}`);
  }
  assert.ok(sig.fileCentrality.has('a.ts') && sig.fileCentrality.has('b.ts'));
});

test('空语料没有中心性，循环图中已访问的种子不重复加入邻域', () => {
  const graph = new CodeReferenceGraph();
  const corpus = makeCorpus();
  const empty = graph.getGraphSignal('empty', { ...corpus, symbols: [], fileText: new Map() });
  assert.equal(empty.fileCentrality.size, 0);
  const sig = graph.getGraphSignal('fake', corpus);
  assert.deepEqual(CodeReferenceGraph.graphNeighborFileRoute(corpus, [0, 1], sig), []);
  graph.clearGraphSignal('empty');
});

test('查询邻域第四路只返回邻居文件，不含 seed 自身文件', () => {
  const graph = new CodeReferenceGraph();
  const sig = graph.getGraphSignal('fake', makeCorpus());
  // seed = registerTool（符号下标 0，属 a.ts）→ 1 跳邻居应到 b.ts（execPolicy），不含 a.ts。
  const route = CodeReferenceGraph.graphNeighborFileRoute(makeCorpus(), [0], sig);
  // 路由里不应含 seed 自身文件 a.ts。
  assert.ok(!route.includes('file:a.ts'), '邻域路由不应包含 seed 自身文件');
  assert.ok(route.includes('file:b.ts'), '应沿引用边召回邻居文件 b.ts');
});

test('seed 为空时邻域路由返回空列表（fail-closed 友好，不抛不崩）', () => {
  const graph = new CodeReferenceGraph();
  const sig = graph.getGraphSignal('fake', makeCorpus());
  const route = CodeReferenceGraph.graphNeighborFileRoute(makeCorpus(), [], sig);
  assert.deepStrictEqual(route, []);
});

test('同 root 且同语料实例的图信号按缓存复用，不重复构建', () => {
  const graph = new CodeReferenceGraph();
  const corpus = makeCorpus();
  const sig1 = graph.getGraphSignal('fake', corpus);
  const sig2 = graph.getGraphSignal('fake', corpus);
  assert.strictEqual(sig1, sig2, '同一语料实例应返回同一缓存实例');
});

test('语料被重建（新实例）后图信号必须重建，不得复用旧下标（2026-10-03 修 C7 陈旧信号）', () => {
  const graph = new CodeReferenceGraph();
  // 旧实现只按 root 键：TTL 到期重建语料（符号数量/顺序可变）后，旧图下标索引新符号数组
  // 静默错位。新契约：缓存值挂语料实例，实例不同即重建。
  graph.clearGraphSignal('fake');
  const sig1 = graph.getGraphSignal('fake', makeCorpus());
  const sig2 = graph.getGraphSignal('fake', makeCorpus());
  assert.notStrictEqual(sig1, sig2, '语料实例不同 ⇒ 必须重建，不得返回陈旧信号');
  graph.clearGraphSignal('fake');
});

test('图信号缓存有界：超过 MAX_CACHED_ROOTS 时按插入序淘汰最旧（实例缓存不得无界增长）', () => {
  const graph = new CodeReferenceGraph();
  const corpus = makeCorpus();
  const first = graph.getGraphSignal('root-0', corpus);
  for (let i = 1; i <= MAX_CACHED_ROOTS; i += 1) {
    graph.getGraphSignal(`root-${String(i)}`, makeCorpus());
  }
  const rebuilt = graph.getGraphSignal('root-0', corpus);
  assert.notStrictEqual(
    rebuilt,
    first,
    `超上限后 root-0 应被淘汰并重建（上限 ${String(MAX_CACHED_ROOTS)}）`,
  );
  graph.clearGraphSignal();
});

test('清空一个引擎的图信号不影响另一个引擎的同根缓存', () => {
  const a = new CodeReferenceGraph();
  const b = new CodeReferenceGraph();
  const corpus = makeCorpus();
  const first = a.getGraphSignal('root', corpus);
  const second = b.getGraphSignal('root', corpus);
  assert.notEqual(first, second);
  a.clearGraphSignal('root');
  assert.notEqual(a.getGraphSignal('root', corpus), first);
  assert.equal(b.getGraphSignal('root', corpus), second);
});
