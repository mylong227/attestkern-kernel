/**
 * repo-map 载荷投送判据（`RepoMapPayload`，L0 → L1，2026-11-08）。
 *
 * 投送策略是「梯度降级」：排名前 3 给完整大纲、4..8 给路径 + 命中符号名、其余只给路径；
 * 关键是**排序结果不变、只改呈现**。本套用例钉住：
 *  1. `plan=null` 逐字复现历史组装（零行为变更）；
 *  2. 梯度档：各档边界正确、零符号文件仍有 `📄 路径` 行、尾部只给路径；
 *  3. `DEGRADE_PLAN` 只保留 Top-1 大纲；
 *  4. 名字档的符号行只列「名字命中查询内容词」的符号（camelCase 拆分后能命中）。
 */
import assert from 'node:assert/strict';
import { SymbolFileFusion } from '../../src/kernel/context/queryStages/symbolFileFusion.ts';
import { CodeGraphIndex } from '../../src/kernel/context/codeGraphIndex.ts';
import { test } from 'vitest';

import { RepoMapPayload } from '../../src/kernel/context/repoMap/repoMapPayload.ts';
import { RepoMap, type SymbolNode } from '../../src/kernel/context/repoMap/repoMap.ts';
import type { IndexedCorpus } from '../../src/kernel/context/contextEngine.ts';

/** 造一个符号。 */
const sym = (file: string, name: string, line = 1, kind: SymbolNode['kind'] = 'function'): SymbolNode => ({
  file,
  line,
  kind,
  name,
  signature: `${kind} ${name}`,
});

/** 只保留 assemble 真正读取的字段（其余字段与本模块无关）。 */
const corpusOf = (symbols: readonly SymbolNode[]): IndexedCorpus =>
  ({ symbols, morph: true }) as unknown as IndexedCorpus;

/** 9 个命中文件（按相关度降序），第 9 个无符号。 */
const FILES = ['f1.ts', 'f2.ts', 'f3.ts', 'f4.ts', 'f5.ts', 'f6.ts', 'f7.ts', 'f8.ts', 'f9.ts'];
const SYMBOLS: readonly SymbolNode[] = [
  sym('f1.ts', 'alpha', 1),
  sym('f2.ts', 'beta', 2),
  sym('f3.ts', 'gamma', 3),
  sym('f4.ts', 'alphaWidget', 4),
  sym('f5.ts', 'delta', 5),
  sym('f6.ts', 'epsilon', 6),
  sym('f7.ts', 'zeta', 7),
  sym('f8.ts', 'eta', 8),
];
const SYMBOL_LINES = SYMBOLS.map((entry) => `L${entry.line} ${entry.kind} ${entry.name} @ ${entry.file}`);

/** 统一入参。 */
const input = {
  corpus: corpusOf(SYMBOLS),
  files: FILES,
  symbols: SYMBOLS,
  query: 'widget',
};

test('互相引用的同名符号不重复加边，缺少声明的文件不参与图传播', () => {
  const symbols = [sym('a.ts', 'widget'), sym('b.ts', 'widget')];
  const graph = CodeGraphIndex.buildCodeGraph({
    symbols, fileText: new Map([['a.ts', 'widget'], ['b.ts', 'widget'], ['empty.ts', 'widget']]),
  });
  assert.deepEqual(graph.adj.map((edges) => edges.map(([id]) => id)), [[1], [0]]);
  const result = SymbolFileFusion.fuse(
    { symbols, files: [], fileText: new Map(), codeGraph: graph }, { graph: true, layered: true },
    new Map(), new Set(), [],
  );
  assert.deepEqual(result.candidateFiles, []);
});

test('符号与文件索引过期时忽略越界命中，不影响有效文件的排序', () => {
  const corpus = {
    symbols: [sym('a.ts', 'widget')], files: [{ rel: 'b.ts' }],
    codeGraph: { n: 1, adj: [[]] }, fileText: new Map<string, string>(),
  };
  const result = SymbolFileFusion.fuse(
    corpus,
    { graph: false, layered: false },
    new Map([[-1, 10], [0, 4], [1, 20]]), new Set([-1, 0, 1]),
    [{ id: 2, score: 100 }, { id: 0, score: 1 }],
  );
  assert.deepEqual([...result.finalScores], [4]);
  assert.deepEqual(result.candidateFiles, ['a.ts', 'b.ts']);
});

test('词形扩展关闭时重复查询复用索引，名字档最多展示三个命中，空文件仍有路径', () => {
  const symbols = Array.from({ length: 5 }, (_, index) => sym('a.ts', 'widget', index + 1));
  const files = Array<string>(3);
  files[0] = 'a.ts';
  files[2] = 'empty.ts';
  const query = { corpus: { ...corpusOf(symbols), morph: false }, files, symbols: [], query: 'widget' };
  const plan = { fullTier: 0, nameTier: 3 };
  const result = RepoMapPayload.assemble(query, plan);
  assert.equal(RepoMapPayload.assemble(query, plan), result);
  assert.equal(result.match(/widget/gu)?.length, 3);
  assert.ok(result.includes('📄 empty.ts'));
  assert.ok(!result.includes('undefined'));
});

test('plan=null：逐字复现历史组装（含 # Relevant Symbols）', () => {
  const outline = RepoMap.outlineText(SYMBOLS.filter((entry) => FILES.includes(entry.file)));
  const expected = [
    '# Repo Map (relevant files)',
    outline,
    '# Relevant Symbols',
    ...SYMBOL_LINES,
  ].join('\n');
  assert.equal(RepoMapPayload.assemble(input, null), expected);
});

test('梯度档（3 + 5）：前 3 给完整大纲，4..8 给路径 + 命中符号名，第 9 只给路径', () => {
  const text = RepoMapPayload.assemble(input, RepoMapPayload.DEFAULT_PLAN);
  const lines = text.split('\n');
  assert.equal(lines[0], '# Repo Map (relevant files)');
  // 前 3：大纲（路径行 + 符号行）。
  assert.ok(lines.includes('📄 f1.ts'));
  assert.ok(lines.includes('   L1 function alpha'));
  assert.ok(lines.includes('   L3 function gamma'));
  // 第 4 档：路径 + 名字命中（查询词 widget ⇒ alphaWidget）。
  assert.ok(lines.includes('📄 f4.ts'));
  assert.ok(lines.includes('   L4 function alphaWidget'));
  // 5..8：路径 + 最多 3 条名字命中（都不命中 ⇒ 只有路径行）。
  assert.ok(lines.includes('📄 f8.ts'));
  // 第 9 档：只给路径。
  assert.ok(lines.includes('📄 f9.ts'));
  const f9Index = lines.indexOf('📄 f9.ts');
  assert.ok(!lines[f9Index + 1]?.startsWith('   L'), '第 9 档不得再带符号行');
  // 尾部固定段。
  assert.ok(lines.includes('# Relevant Symbols'));
  assert.ok(text.includes(`L1 function alpha @ f1.ts`));
});

test('DEGRADE_PLAN：只保留 Top-1 完整大纲，其余只给路径', () => {
  const text = RepoMapPayload.assemble(input, RepoMapPayload.DEGRADE_PLAN);
  const lines = text.split('\n');
  assert.ok(lines.includes('📄 f1.ts'));
  assert.ok(lines.includes('   L1 function alpha'));
  const f2Index = lines.indexOf('📄 f2.ts');
  assert.ok(!lines[f2Index + 1]?.startsWith('   '), 'Top-1 之后的文件都不带符号行');
});

test('零符号文件在完整大纲档仍有 📄 路径行（不被信息分层抹掉）', () => {
  const text = RepoMapPayload.assemble(input, { fullTier: 9, nameTier: 0 });
  const lines = text.split('\n');
  const f9Index = lines.indexOf('📄 f9.ts');
  assert.ok(f9Index >= 0, '无符号文件必须仍可见');
  assert.ok(!lines[f9Index + 1]?.startsWith('   L'), '无符号文件没有符号行');
});

test('排序结果不变：载荷里的文件顺序 = 输入相关度顺序', () => {
  const text = RepoMapPayload.assemble(input, { fullTier: 0, nameTier: 0 });
  const order = [...text.matchAll(/📄 (\S+)/gu)].map((match) => match[1]);
  assert.deepEqual(order, FILES);
});
