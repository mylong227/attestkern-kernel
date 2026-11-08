/**
 * `StyleCheck` 的判据（2026-11-08 审计 P3）：`function` 声明与 `console.log(` 必须可机检，
 * 同时不能把 `typeof x === 'function'` / 正则字面量 / 注释示例误报成违规。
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
  scan(root: string): { violations: { file: string }[]; scanned: { src: number; scripts: number } };
}

const loadGate = async (): Promise<StyleCheckLike> => {
  const module = await GateScriptLoader.load<{ StyleCheck: StyleCheckLike }>(
    REPO,
    'scripts/styleCheck.mjs',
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

test('StyleCheck：typeof / 字符串 / 正则字面量 / 注释不误报', async () => {
  const gate = await loadGate();
  const text = [
    "const isFn = typeof value === 'function';",
    'const pattern = /(?:const|class|function)\\s+(\\w+)/;',
    '// function legacy() {}',
    '/* function commented() {} */',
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
});

