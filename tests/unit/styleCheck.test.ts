/**
 * `StyleCheck` 的判据：`function` 声明/表达式与 `console.log(` 必须可机检，
 * 同时不能把 `typeof x === 'function'` / 正则 / 字符串 / 注释误报成违规。
 *
 * 2026-11-11 审计 P2（重写口径）：旧实现「正则剥注释 + 正则扫 function」有两类缺陷——
 *  - 误报：行尾注释 `// function fake() {}`、字符串 `'export function inString() {}'`、
 *    模板字面量都被当成声明（所以旧门禁不敢扩到 `tests/`，那里满是 function 夹具字符串）；
 *  - 漏报：`const f = function () {}`（函数表达式）同样违反「禁 function 关键字」却没被算违规。
 * 现用 TypeScript AST 判定，并把扫描面扩到 tests/examples（宪法要求「全仓」）。
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface Violation {
  line: number;
  rule: string;
  snippet: string;
}

interface StyleCheckLike {
  scanText(
    text: string,
    rules?: { functionDeclaration?: boolean; consoleLog?: boolean },
  ): Violation[];
  stripComments(text: string): string;
  scan(root: string): {
    violations: { file: string; line: number; rule: string }[];
    scanned: { src: number; scripts: number; tests: number; examples: number };
  };
}

const loadGate = async (): Promise<StyleCheckLike> => {
  const module = await GateScriptLoader.load<{ StyleCheck: StyleCheckLike }>(
    REPO,
    'scripts/styleCheck.ts',
  );
  return module.StyleCheck;
};

test('StyleCheck：function 声明 / generator / async 都命中，行号按原文', async () => {
  const gate = await loadGate();
  const text = ['export const ok = 1;', 'function named() {}', 'export async function later() {}'].join('\n');
  const violations = gate.scanText(text);
  assert.deepEqual(
    violations.map((violation) => [violation.line, violation.rule]),
    [
      [2, 'function 声明'],
      [3, 'function 声明'],
    ],
  );
});

test('StyleCheck：函数表达式（const f = function () {}）也命中（旧正则漏判）', async () => {
  const gate = await loadGate();
  const text = ['const f = function () {', '  return 1;', '};'].join('\n');
  const violations = gate.scanText(text);
  assert.deepEqual(
    violations.map((violation) => [violation.line, violation.rule]),
    [[1, 'function 表达式']],
  );
});

test('StyleCheck：typeof / 正则字面量 / 注释 / 字符串 / 模板都不误报', async () => {
  const gate = await loadGate();
  const text = [
    "const isFn = typeof value === 'function';",
    'const pattern = /(?:const|class|function)\\s+(\\w+)/;',
    '// function legacy() {}',
    '/* function commented() {} */',
    'const a = 1; // function trailingComment() {}',
    "const s = 'export function inString() {}';",
    'const t = `function inTemplate() {}`;',
  ].join('\n');
  assert.deepEqual(gate.scanText(text), []);
});

test('StyleCheck：console.log 只在显式启用时命中（src 规则）', async () => {
  const gate = await loadGate();
  const text = 'console.log("leak");\n';
  assert.deepEqual(gate.scanText(text), []);
  const violations = gate.scanText(text, { consoleLog: true });
  assert.equal(violations.length, 1);
  assert.equal(violations[0]?.rule, 'console.log');
  assert.equal(gate.scanText('console["log"]("leak");\n', { consoleLog: true }).length, 1);
});

test('StyleCheck.stripComments：行尾注释与块注释都剥掉，字符串/模板内容保留', async () => {
  const gate = await loadGate();
  const text = [
    'const url = "https://example.test/a";',
    'const keep = `x // y`;',
    'const v = 1; // 注释',
    '/* 块注释',
    '   多行 */',
    'const w = 2;',
  ].join('\n');
  const stripped = gate.stripComments(text);
  assert.equal(stripped.length, text.length, '剥注释必须等长（行号不漂移）');
  assert.equal(stripped.split('\n').length, text.split('\n').length, '换行数量不得变化');
  assert.equal(stripped.includes('https://example.test/a'), true, '字符串里的 // 不是注释');
  assert.equal(stripped.includes('x // y'), true, '模板里的 // 不是注释');
  assert.equal(stripped.includes('// 注释'), false, '行尾注释必须剥掉');
  assert.equal(stripped.includes('块注释'), false, '块注释必须剥掉');
  assert.equal(stripped.includes('const w = 2;'), true, '块注释之后的代码保留');
});

test(
  'StyleCheck：全仓扫描覆盖 src / scripts / tests / examples，且当前零违规',
  async () => {
    const gate = await loadGate();
    const result = gate.scan(REPO);
    assert.deepEqual(
      result.violations.map((violation) => `${violation.file}:${String(violation.line)} ${violation.rule}`),
      [],
      '全仓（含 tests/examples）必须零 function 声明/表达式',
    );
    assert.ok(result.scanned.src > 1000, 'src 必须被扫描');
    assert.ok(result.scanned.tests > 200, 'tests 必须被扫描（宪法「全仓」的另一半）');
    assert.ok(result.scanned.examples > 0, 'examples 必须被扫描');
  },
  // coverage（forks + Istanbul 注入）下全仓扫描显著变慢；240s 避免满并发（1180 fork）
  // 高负载 flaky（实测独立 7s、满并发 >120s），断言不变——零违规与扫描面下限仍是同一判据。
  240_000,
);
