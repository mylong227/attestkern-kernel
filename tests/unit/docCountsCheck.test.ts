/**
 * `DocCountsCheck` 的判据（2026-11-08 审计 P2）：README 的「<n> 文件 / <m> 用例」必须可证伪。
 *
 * 真实仓里 README 的旧数（147/765、156/786）与 CHANGELOG（152/778）长期互相矛盾；本判据
 * 用临时 fixture 证明：声明正确 ⇒ 绿，声明漂移 ⇒ 红并点名实测数，README 无声明 ⇒ 红。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface EvaluateResult {
  ok: boolean;
  actual: { files: number; cases: number };
  claims: readonly { files: number; cases: number; raw: string }[];
  problems: string[];
}

interface DocCountsCheckLike {
  countTests(root: string): { files: number; cases: number };
  parseClaims(text: string): { files: number; cases: number; raw: string }[];
  evaluate(root: string): EvaluateResult;
}

const loadGate = async (): Promise<DocCountsCheckLike> => {
  const module = await GateScriptLoader.load<{ DocCountsCheck: DocCountsCheckLike }>(
    REPO,
    'scripts/docCountsCheck.mjs',
  );
  return module.DocCountsCheck;
};

/** 夹具：2 个 .test.ts / 3 条 test( 或 it( 声明。 */
const fixture = (readme: string): string => {
  const root = mkdtempSync(join(tmpdir(), 'omni-doc-counts-'));
  mkdirSync(join(root, 'tests', 'unit'), { recursive: true });
  writeFileSync(
    join(root, 'tests', 'unit', 'a.test.ts'),
    "test('a', () => {});\nit('b', () => {});\n",
  );
  writeFileSync(join(root, 'tests', 'unit', 'b.test.ts'), "test('c', () => {});\n");
  writeFileSync(join(root, 'README.md'), readme);
  return root;
};

test('DocCountsCheck：文件数 + 用例声明数静态计数', async () => {
  const gate = await loadGate();
  const root = fixture('docs\n');
  try {
    const actual = gate.countTests(root);
    assert.equal(actual.files, 2);
    assert.equal(actual.cases, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('DocCountsCheck：README 声明一致 ⇒ 绿；文件数漂移 / 用例数低于声明数 ⇒ 红', async () => {
  const gate = await loadGate();
  const correct = fixture('`npm test` 当前 **2 文件 / 3 用例**。\n');
  try {
    const result = gate.evaluate(correct);
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
    assert.deepEqual(result.claims.map((claim) => [claim.files, claim.cases]), [[2, 3]]);
  } finally {
    rmSync(correct, { recursive: true, force: true });
  }

  // 用例数是下界：it.each 会把一条声明展开成多条，README 写实测值（更大）必须通过。
  const expanded = fixture('`npm test` 当前 **2 文件 / 4 用例**。\n');
  try {
    const result = gate.evaluate(expanded);
    assert.equal(result.ok, true, '用例数高于声明数（.each 展开）应通过');
  } finally {
    rmSync(expanded, { recursive: true, force: true });
  }

  const stale = fixture('`npm test` 当前 **1 文件 / 3 用例**。\n');
  try {
    const result = gate.evaluate(stale);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('文件数应为 2')));
  } finally {
    rmSync(stale, { recursive: true, force: true });
  }

  const tooLow = fixture('`npm test` 当前 **2 文件 / 2 用例**。\n');
  try {
    const result = gate.evaluate(tooLow);
    assert.equal(result.ok, false, '用例数少于声明数必须红');
    assert.ok(result.problems.some((problem) => problem.includes('不得少于声明数 3')));
  } finally {
    rmSync(tooLow, { recursive: true, force: true });
  }

  const overclaim = fixture('`npm test` 当前 **2 文件 / 999999 用例**。\n');
  try {
    const result = gate.evaluate(overclaim);
    assert.equal(result.ok, false, '用例数明显高于实测必须红（上界判据）');
    assert.ok(result.problems.some((problem) => problem.includes('疑似虚报')));
  } finally {
    rmSync(overclaim, { recursive: true, force: true });
  }

  const silent = fixture('没有计数声明。\n');
  try {
    const result = gate.evaluate(silent);
    assert.equal(result.ok, false, '无声明也必须红（fail-closed）');
  } finally {
    rmSync(silent, { recursive: true, force: true });
  }
});

