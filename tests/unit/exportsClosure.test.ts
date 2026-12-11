/**
 * `ExportsClosure.verify` 的判据（2026-11-08 审计 P1）：发布承诺必须可机检。
 *
 * 该检查是 `scripts/build.ts`（构建末尾）与 `scripts/exportsClosure.ts`（prepack）的
 * **同一份实现**——构建路径复用 CLI 的 verify，避免出现第三份手写清单检查。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface VerifyResult {
  wildcards: readonly string[];
  explicit: number;
  missing: number;
  missingTargets: readonly { key: string; target: string }[];
}

interface ExportsClosureLike {
  verify(root: string, exportsMap: Record<string, unknown>): VerifyResult;
}

const loadGate = async (): Promise<ExportsClosureLike> => {
  const module = await GateScriptLoader.load<{ ExportsClosure: ExportsClosureLike }>(
    REPO,
    'scripts/exportsClosure.ts',
  );
  return module.ExportsClosure;
};

test('ExportsClosure.verify：通配 / 显式条目 / 缺失 dist 目标逐项报告', async () => {
  const gate = await loadGate();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-exports-closure-'));
  try {
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'dist', 'index.js'), 'export {};\n');
    const result = gate.verify(root, {
      '.': './dist/index.js',
      './missing': './dist/missing.js',
      './package.json': './package.json',
      './*': './dist/*.js',
    });
    assert.deepEqual(result.wildcards, ['./*']);
    assert.equal(result.explicit, 2, '只有 ./dist/* 的两条显式目标计入');
    assert.equal(result.missing, 1);
    assert.deepEqual(
      result.missingTargets.map((miss) => miss.key),
      ['./missing'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
