/**
 * `ApiSurfaceGate` 的判据（2026-11-08 审计 P0）：公开面上限先行 + golden 缺失 fail-closed。
 *
 * 旧实现两处 fail-open：`--update-golden` 先写盘、后发现 61 符号超限；`--check` 在
 * `api-golden.json` 缺失时静默退化成「只查上限」并退出 0。这里直接测纯判定方法。
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface ApiSurfaceGateLike {
  capProblems(exported: readonly string[]): string[];
  goldenProblems(
    exported: readonly string[],
    goldenSymbols: readonly string[] | undefined,
  ): { problems: string[]; removed: string[]; added: string[] };
  readGolden(path: string): { symbols: string[] } | { problems: string[] };
}

const loadGate = async (): Promise<ApiSurfaceGateLike> => {
  const module = await GateScriptLoader.load<{ ApiSurfaceGate: ApiSurfaceGateLike }>(
    REPO,
    'scripts/apiSurface.mjs',
  );
  return module.ApiSurfaceGate;
};

const symbols = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `Symbol${String(index)}`);

test('ApiSurfaceGate：上限判定在任何写盘之前独立可用（60 绿 / 61 红）', async () => {
  const gate = await loadGate();
  assert.deepEqual(gate.capProblems(symbols(60)), []);
  const over = gate.capProblems(symbols(61));
  assert.equal(over.length, 1);
  assert.match(over[0] ?? '', /公开面超限：61 > 60/u);
});

test('ApiSurfaceGate：golden 缺失即 fail-closed（不再静默降级成只查上限）', async () => {
  const gate = await loadGate();
  const missing = gate.goldenProblems(['A'], undefined);
  assert.equal(missing.problems.length, 1);
  assert.match(missing.problems[0] ?? '', /api-golden\.json/u);
  assert.match(missing.problems[0] ?? '', /fail-closed/u);

  const readMissing = gate.readGolden(`${REPO}/scripts/definitely-not-a-golden.json`);
  assert.ok('problems' in readMissing && readMissing.problems.length === 1);
});

test('ApiSurfaceGate：新增 / 消失符号逐条点名', async () => {
  const gate = await loadGate();
  const drift = gate.goldenProblems(['A', 'B'], ['A']);
  assert.deepEqual(drift.added, ['B']);
  assert.deepEqual(drift.removed, []);
  assert.ok(drift.problems.some((problem) => problem.includes('新增: B')));
  const clean = gate.goldenProblems(['A', 'B'], ['A', 'B']);
  assert.deepEqual(clean.problems, []);
});

