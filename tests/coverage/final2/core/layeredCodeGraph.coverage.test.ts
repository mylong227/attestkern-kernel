/**
 * 覆盖率补测（final2 / context）：`LayeredCodeGraph` 的选项默认值、层坐标加权、
 * 稀疏边写入与作用域归属残余分支。
 *
 * 覆盖目标：
 *  - `resolveOptions`：缺省值（undefined）与显式选项两侧；
 *  - `indexByName` / `indexByFile`：稀疏符号数组（undefined 槽位）与同名聚合；
 *  - `layerWeight`：导出/跨模块/大参数表三条调权分支与关闭开关；
 *  - `pushEdge`：自环、非正权重、弱重边不覆盖、强重边覆盖；
 *  - `collectEdges`：无符号文件跳过、短词/噪声词跳过、同文件引用不建边、自引用不建边、
 *    `maxRefsPerFile` 内层与外层双重截断；
 *  - `arityOf`：空参数列表（`f( )`）；
 *  - `layeredFileRoute`：稀疏符号表（undefined 槽位）跳过。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { EdgeBuildContext } from '../../../../src/kernel/context/layeredCodeGraph/edgeBuildContext.ts';
import type { NodeLayer } from '../../../../src/kernel/context/layeredCodeGraph.ts';
import { LayeredCodeGraph } from '../../../../src/kernel/context/layeredCodeGraph.ts';
import type { SymbolNode } from '../../../../src/kernel/context/repoMap/repoMap.ts';

const sym = (file: string, line: number, name: string, signature: string): SymbolNode => ({
  file,
  line,
  kind: 'function',
  name,
  signature,
});

const layer = (module: string, arity: number, exported: boolean, indent = 0): NodeLayer => ({
  module,
  arity,
  exported,
  indent,
});

test('resolveOptions：缺省与显式两侧', () => {
  assert.deepEqual(LayeredCodeGraph.resolveOptions(undefined), {
    maxRefsPerFile: 64,
    crossModuleBoost: true,
    exportBoost: true,
    maxScopeSpan: 120,
  });
  assert.deepEqual(
    LayeredCodeGraph.resolveOptions({
      maxRefsPerFile: 2,
      crossModuleBoost: false,
      exportBoost: false,
      maxScopeSpan: 5,
    }),
    { maxRefsPerFile: 2, crossModuleBoost: false, exportBoost: false, maxScopeSpan: 5 },
  );
});

test('indexByName / indexByFile：同名聚合与稀疏槽位', () => {
  const sparse = new Array<SymbolNode>(3);
  sparse[1] = sym('a.ts', 3, 'alpha', 'function alpha()');
  const byName = LayeredCodeGraph.indexByName(sparse);
  assert.deepEqual(byName.get('alpha'), [1]);

  const duplicated = [sym('a.ts', 1, 'dup', 'function dup()'), sym('b.ts', 2, 'dup', 'function dup()')];
  assert.deepEqual(LayeredCodeGraph.indexByName(duplicated).get('dup'), [0, 1]);

  const byFile = LayeredCodeGraph.indexByFile(duplicated);
  assert.deepEqual(byFile.get('a.ts'), [0]);
  assert.deepEqual(byFile.get('b.ts'), [1]);
  assert.equal(byFile.size, 2);
  // 稀疏符号表的 undefined 槽位不进入文件索引。
  assert.deepEqual([...LayeredCodeGraph.indexByFile(sparse).values()], [[1]]);
});

test('scopeOwners：缩进回落与行距超限都会弹出作用域', () => {
  const lines = [
    'function outer() {', // 1
    '  function inner() {', // 2
    '    x();', // 3
    '  }', // 4
    '}', // 5
  ];
  const outer = sym('a.ts', 1, 'outer', 'function outer() {');
  const inner = sym('a.ts', 2, 'inner', '  function inner() {');
  // 缩进回落：第 4 行缩进 2 < inner 的 2？相等不弹；第 5 行缩进 0 弹出 inner。
  const owners = LayeredCodeGraph.scopeOwners(lines, [outer, inner], 120);
  assert.equal(owners[4], 0, 'L5 回落到 outer 的作用域');
  // 行距超限：maxSpan = 0 时引用行 3 与两个符号定义行都超距，回落 -1。
  const tight = LayeredCodeGraph.scopeOwners(lines, [outer, inner], 0);
  assert.equal(tight[2], -1, '行距超限后无可用宿主');
});

test('collectEdges：不一致的索引上下文按守卫跳过（宿主 id / 层坐标 / 符号缺失）', () => {
  const alpha = sym('a.ts', 1, 'alpha', 'function alpha()');
  const corpus = {
    symbols: [alpha],
    fileText: new Map<string, string>([['a.ts', ['function alpha() {', '  ghost()', '}'].join('\n')]]),
  };
  const opt = LayeredCodeGraph.resolveOptions({ maxRefsPerFile: 8 });
  const base = {
    syms: [alpha],
    byFile: new Map<string, readonly number[]>([['a.ts', [0]]]),
    nameToIds: new Map<string, readonly number[]>([['ghost', [9]]]),
    df: new Map<string, number>(),
    opt,
  };
  // 宿主 id 在局部索引里是 undefined 槽位：跳过。
  const missingHostId = LayeredCodeGraph.collectEdges(corpus, {
    ...base,
    byFile: new Map<string, readonly number[]>([['a.ts', [undefined, 0] as unknown as number[]]]),
    layers: [layer('a', 0, false)],
  } as unknown as EdgeBuildContext);
  assert.equal(missingHostId.size, 0);
  // 宿主层坐标缺失：跳过。
  const missingHostLayer = LayeredCodeGraph.collectEdges(corpus, { ...base, layers: [] } as unknown as EdgeBuildContext);
  assert.equal(missingHostLayer.size, 0);
  // 目标符号 / 层坐标缺失：跳过。
  const missingTarget = LayeredCodeGraph.collectEdges(corpus, {
    ...base,
    layers: [layer('a', 0, false)],
  } as unknown as EdgeBuildContext);
  assert.equal(missingTarget.size, 0);
});

test('collectEdges：文档频率缺失时回退 1（仍按层坐标建边）', () => {
  const alpha = sym('a.ts', 1, 'alpha', 'function alpha()');
  const beta = sym('b.ts', 1, 'beta', 'function beta()');
  const corpus = {
    symbols: [alpha, beta],
    fileText: new Map<string, string>([['a.ts', ['function alpha() {', '  beta()', '}'].join('\n')]]),
  };
  const edges = LayeredCodeGraph.collectEdges(corpus, {
    syms: [alpha, beta],
    layers: [layer('a', 0, false), layer('b', 0, false)],
    nameToIds: new Map<string, readonly number[]>([['beta', [1]]]),
    byFile: new Map<string, readonly number[]>([['a.ts', [0]], ['b.ts', [1]]]),
    df: new Map<string, number>(),
    opt: LayeredCodeGraph.resolveOptions({ maxRefsPerFile: 8 }),
  } as unknown as EdgeBuildContext);
  assert.equal(edges.get(0)?.get(1), 0.45 * 1.15);
});

test('layerWeight：导出 / 跨模块 / 大参数表三条调权', () => {
  const opt = LayeredCodeGraph.resolveOptions(undefined);
  const base = 0.9 / (1 + Math.log2(1 + 1));
  assert.ok(Math.abs(LayeredCodeGraph.layerWeight(layer('m', 0, false), layer('m', 0, false), 1, opt) - base) < 1e-12);
  const exportedCross = LayeredCodeGraph.layerWeight(layer('other', 1, true), layer('m', 4, false), 1, opt);
  assert.ok(exportedCross > base);
  const noBoost = LayeredCodeGraph.resolveOptions({ crossModuleBoost: false, exportBoost: false });
  assert.ok(Math.abs(LayeredCodeGraph.layerWeight(layer('other', 1, true), layer('m', 0, false), 1, noBoost) - base) < 1e-12);
});

test('pushEdge：自环 / 非正权重 / 弱重边 / 强重边', () => {
  const edges = new Map<number, Map<number, number>>();
  LayeredCodeGraph.pushEdge(edges, 1, 1, 2);
  LayeredCodeGraph.pushEdge(edges, 1, 2, 0);
  assert.equal(edges.size, 0);
  LayeredCodeGraph.pushEdge(edges, 1, 2, 5);
  LayeredCodeGraph.pushEdge(edges, 1, 2, 3);
  assert.equal(edges.get(1)?.get(2), 5);
  LayeredCodeGraph.pushEdge(edges, 1, 2, 9);
  assert.equal(edges.get(1)?.get(2), 9);
});

test('collectEdges：无符号文件 / 噪声词 / 同文件引用 / 自引用均不建边', () => {
  const symbols: readonly SymbolNode[] = [
    sym('a.ts', 1, 'alpha', 'function alpha()'),
    sym('a.ts', 5, 'beta', 'function beta()'),
    sym('b.ts', 1, 'gamma', 'function gamma()'),
  ];
  const corpus = {
    symbols,
    fileText: new Map<string, string>([
      ['a.ts', ['function alpha() {', '  data beta() alpha()', '}', '', 'function beta() {', '}', ''].join('\n')],
      ['b.ts', 'function gamma() {\n}'],
      ['no-symbols.ts', 'function alpha() {}'],
    ]),
  };
  const graph = LayeredCodeGraph.buildLayeredCodeGraph(corpus, { maxRefsPerFile: 8 });
  assert.equal(graph.n, 3);
  // alpha 行里的 `beta` 是同文件引用、`alpha` 是自引用，两者都不建边；`data` 是噪声词。
  assert.equal(LayeredCodeGraph.edgeCountOf(graph), 0);
});

test('collectEdges：maxRefsPerFile 同时截断内层与外层循环', () => {
  const symbols: readonly SymbolNode[] = [
    sym('a.ts', 1, 'alpha', 'function alpha()'),
    sym('b.ts', 1, 'beta', 'function beta()'),
    sym('c.ts', 1, 'gamma', 'function gamma()'),
  ];
  const corpus = {
    symbols,
    fileText: new Map<string, string>([
      ['a.ts', ['function alpha() {', '  beta() gamma()', '}'].join('\n')],
      ['b.ts', 'function beta() {\n}'],
      ['c.ts', 'function gamma() {\n}'],
    ]),
  };
  const graph = LayeredCodeGraph.buildLayeredCodeGraph(corpus, { maxRefsPerFile: 1 });
  // 每条引用建双向边；上限 1 条引用 = 2 条有向边。
  assert.equal(LayeredCodeGraph.edgeCountOf(graph), 2);
});

test('arityOf：空参数列表（含空白）记 0', () => {
  assert.equal(LayeredCodeGraph.arityOf('function f( )'), 0);
  assert.equal(LayeredCodeGraph.arityOf('function f(a: string)'), 1);
});

test('layeredFileRoute：稀疏符号表的 undefined 槽位被跳过', () => {
  const sparse = new Array<SymbolNode>(3);
  sparse[1] = sym('a.ts', 1, 'alpha', 'function alpha()');
  const graph = { n: 3, adj: [[], [], []] };
  const route = LayeredCodeGraph.layeredFileRoute(sparse, graph, new Map([[1, 1]]), 10);
  assert.deepEqual(route, ['a.ts']);
});
