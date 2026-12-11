/**
 * `scripts/lib/sourceGraph.ts` 的判据：三种 import 形态、specifier 解析、目录遍历。
 *
 * 这是六个门禁共用的一份实现（2026-11-08 审计 P2 抽取），所以它的漏检会同时放大到
 * reachability / arch / boundary / maturity / view 五道门——必须有自己的红灯。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface SourceGraphLike {
  importSpecifiers(text: string): readonly string[];
  resolveSpecifier(
    fromFile: string,
    specifier: string,
    knownFiles?: ReadonlySet<string>,
  ): string | undefined;
  walkSources(
    root: string,
    options?: {
      extensions?: readonly string[];
      skipDeclarationFiles?: boolean;
      sorted?: boolean;
    },
  ): string[];
}

const loadSourceGraph = async (): Promise<SourceGraphLike> => {
  const module = await GateScriptLoader.load<{ SourceGraph: SourceGraphLike }>(
    REPO,
    'scripts/lib/sourceGraph.ts',
  );
  return module.SourceGraph;
};

test('sourceGraph：无空白的合法导入也不得漏检（2026-11-10 门禁回归）', async () => {
  const graph = await loadSourceGraph();
  const text = [
    'import{execSync}from"node:fs";',
    'import"node:os";',
    'export*from"./star.js";',
    'const lazy = await import ("./spaced.ts");',
  ].join('\n');
  const specs = graph.importSpecifiers(text);
  for (const expected of ['node:fs', 'node:os', './star.js', './spaced.ts']) {
    assert.ok(specs.includes(expected), `必须检出 ${expected}（实际 ${specs.join(', ')}）`);
  }
});

test('sourceGraph：三种 import 形态（from / 副作用 / 动态）全部可见', async () => {
  const graph = await loadSourceGraph();
  const text = [
    "import { join } from 'node:path';",
    "import 'node:fs';",
    "import fs from 'fs';",
    'export { x } from "./x.js";',
    "const lazy = await import('./lazy.ts');",
    "const quoted = await import(`./backtick.ts`);",
  ].join('\n');
  const specs = graph.importSpecifiers(text);
  for (const expected of [
    'node:path',
    'node:fs',
    'fs',
    './x.js',
    './lazy.ts',
    './backtick.ts',
  ]) {
    assert.ok(specs.includes(expected), `未识别 import 形态：${expected}（读到：${specs.join(', ')}）`);
  }
});

test('sourceGraph：.js → .ts / 原样 / index.ts 三种解析候选', async () => {
  const graph = await loadSourceGraph();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-source-graph-'));
  try {
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(root, 'nested', 'index.ts'), 'export const nested = 1;\n');
    const consumer = join(root, 'consumer.ts');
    writeFileSync(consumer, 'export const consumer = 1;\n');

    assert.equal(graph.resolveSpecifier(consumer, './a.js'), join(root, 'a.ts'));
    assert.equal(graph.resolveSpecifier(consumer, './nested'), join(root, 'nested', 'index.ts'));
    assert.equal(graph.resolveSpecifier(consumer, './missing.ts'), undefined);

    const known = new Set([join(root, 'a.ts')]);
    assert.equal(graph.resolveSpecifier(consumer, './a.js', known), join(root, 'a.ts'));
    assert.equal(graph.resolveSpecifier(consumer, './nested', known), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sourceGraph：目录遍历排除 .d.ts，保留嵌套文件', async () => {
  const graph = await loadSourceGraph();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-source-walk-'));
  try {
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(root, 'a.d.ts'), 'export declare const a: 1;\n');
    writeFileSync(join(root, 'nested', 'b.ts'), 'export const b = 1;\n');
    writeFileSync(join(root, 'note.md'), '# not source\n');
    const files = graph.walkSources(root);
    assert.equal(files.length, 2, `应只收 .ts（排除 .d.ts / .md）：${files.join(', ')}`);
    assert.ok(files.some((file) => file.endsWith(join('nested', 'b.ts'))));
    assert.ok(files.every((file) => !file.endsWith('.d.ts')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

