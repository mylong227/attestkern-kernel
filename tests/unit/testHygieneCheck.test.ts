/**
 * 测试反模式门禁的自证（2026-12-11 CR）：门禁必须能被**故意违规**打红。
 *
 * 现场缺陷：`ASSERTION` 里的 `\bassert\w+\(` 把 `assertAll(...)` 当断言，于是零断言
 * 用例长期假绿；且注释里的 `// expect(...)` 也算断言（判定前未剥注释）。本文件把三种
 * 形态钉成判据。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface HygieneFinding {
  readonly file: string;
  readonly kind: string;
}

interface HygieneGate {
  scan(root: string): HygieneFinding[];
}

const loadGate = async (): Promise<HygieneGate> => {
  const module = await GateScriptLoader.load<{ TestHygieneCheck: HygieneGate }>(
    REPO,
    'scripts/testHygieneCheck.ts',
  );
  return module.TestHygieneCheck;
};

/** 在临时 tests 目录里放一个用例文件并扫描。 */
const scanOf = async (source: string): Promise<readonly HygieneFinding[]> => {
  const gate = await loadGate();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-hygiene-'));
  try {
    mkdirSync(join(root, 'unit'), { recursive: true });
    writeFileSync(join(root, 'unit', 'sample.test.ts'), source);
    return gate.scan(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test('助手调用（assertAll）不算断言 ⇒ 命中零断言', async () => {
  const findings = await scanOf("test('x', () => { probe.assertAll(specs); });\n");
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.kind, 'zero-assertion');
});

test('注释里的 expect 不算断言 ⇒ 命中零断言', async () => {
  const findings = await scanOf("test('x', () => {\n  // expect(1).toBe(1)\n});\n");
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.kind, 'zero-assertion');
});

test('真实断言（assert.* / expect()）不命中', async () => {
  assert.equal((await scanOf("test('x', () => { assert.equal(1, 1); });\n")).length, 0);
  assert.equal((await scanOf("test('x', () => { expect(1).toBe(1); });\n")).length, 0);
});
