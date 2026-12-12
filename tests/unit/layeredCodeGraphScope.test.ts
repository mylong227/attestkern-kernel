/**
 * 层化图的作用域层判据必须按**源码缩进**（2026-12-12 CR5 P2 / R4-p14-5）。
 *
 * 生产口径下 `extractSymbols` 产出的 `signature` 已 trim，直接取它的缩进恒为 0 ⇒
 * 引用行被归给跨作用域的邻近符号。本用例用「已 trim 的签名 + 带缩进的源码」复现生产形态。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LayeredCodeGraph } from '../../src/kernel/context/layeredCodeGraph.ts';
import type { SymbolNode } from '../../src/kernel/context/repoMap/repoMap.ts';

const LINES = [
  'export function outer() {', // 1
  '  function inner() {', // 2
  '    betahelper();', // 3
  '  }', // 4
  '  alphahelper();', // 5
  '}', // 6
  'outsidehelper();', // 7
];

/** 生产形态：签名已被 trim（没有前导缩进），只有行号与源码能提供作用域信息。 */
const OUTER: SymbolNode = {
  file: 'a.ts',
  line: 1,
  kind: 'function',
  name: 'outer',
  signature: 'export function outer() {',
};
const INNER: SymbolNode = {
  file: 'a.ts',
  line: 2,
  kind: 'function',
  name: 'inner',
  signature: 'function inner() {',
};

test('scopeOwners：嵌套函数内的引用归属内层，闭合后的引用回落到外层（签名已 trim）', () => {
  const owners = LayeredCodeGraph.scopeOwners(LINES, [OUTER, INNER], 120);

  assert.equal(owners[2], 1, 'L3 的 betahelper() 归属 inner');
  assert.equal(owners[4], 1, 'L5 仍在 inner 的作用域链内');
  assert.equal(owners[6], 0, 'L7 已退出 inner（缩进 0 < inner 定义缩进 2）⇒ 归属 outer');
});

test('nodeLayers：缩进取自源码行而非已 trim 的签名', () => {
  const layers = LayeredCodeGraph.nodeLayers([OUTER, INNER], new Map([['a.ts', LINES.join('\n')]]));
  assert.equal(layers[0]?.indent, 0);
  assert.equal(layers[1]?.indent, 2, 'inner 的层缩进必须是源码里的 2，不能是签名 trim 后的 0');
});

test('nodeLayers：源码缺失/行号越界时回落到签名（不抛错）', () => {
  const noText = LayeredCodeGraph.nodeLayers([INNER]);
  assert.equal(noText[0]?.indent, 0);
  const outOfRange: SymbolNode = { ...INNER, line: 99 };
  const layers = LayeredCodeGraph.nodeLayers([outOfRange], new Map([['a.ts', LINES.join('\n')]]));
  assert.equal(layers[0]?.indent, 0);
});
