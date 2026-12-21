/**
 * `ApiSurfaceGate` 的判据（2026-11-08 审计 P0）：公开面上限先行 + golden 缺失 fail-closed。
 *
 * 旧实现两处 fail-open：`--update-golden` 先写盘、后发现 61 符号超限；`--check` 在
 * `api-golden.json` 缺失时静默退化成「只查上限」并退出 0。这里直接测纯判定方法。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface ApiSurfaceGateLike {
  new (read: (path: string) => string, write: (path: string, text: string) => void): {
    readGolden(path: string): { signatures: unknown } | { problems: string[] };
    wildcardProblems(entries: readonly string[]): string[];
    run(argv: readonly string[], surface: { symbols(): string[]; wildcards(): string[] }): number;
  };
  capProblems(exported: readonly string[]): string[];
  goldenProblems(
    exported: readonly string[],
    goldenSymbols: readonly string[] | undefined,
  ): { problems: string[]; removed: string[]; added: string[] };
}

const loadGate = async (): Promise<ApiSurfaceGateLike> => {
  const module = await GateScriptLoader.load<{ ApiSurfaceGate: ApiSurfaceGateLike }>(
    REPO,
    'scripts/apiSurface.ts',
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

  const reader = new gate((path) => readFileSync(path, 'utf8'), () => assert.fail('只读检查不得写盘'));
  const readMissing = reader.readGolden(`${REPO}/scripts/definitely-not-a-golden.json`);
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

test('通配转发逐条冻结，替换目标、重复和未清除的旧登记均报告具体路径', async () => {
  const Gate = await loadGate();
  const old = 'src/barrel.ts -> ./old.ts';
  const added = 'src/barrel.ts -> ./new.ts';
  const gate = new Gate(() => JSON.stringify([old]), () => assert.fail('不得写盘'));
  assert.deepEqual(gate.wildcardProblems([old]), []);
  const drift = gate.wildcardProblems([added]);
  assert.equal(drift.length, 2);
  assert.ok(drift.some((line) => line.includes(added)));
  assert.ok(drift.some((line) => line.includes(old)));
  assert.equal(gate.wildcardProblems([old, old]).length, 1);
  assert.equal(gate.wildcardProblems([]).length, 1);
});

test('通配清单不可用时拒绝放行，更新顶层符号快照也不能绕过检查', async () => {
  const Gate = await loadGate();
  for (const raw of ['{', '{}', '[42]', '["same","same"]']) {
    const gate = new Gate(() => raw, () => assert.fail('不得写盘'));
    assert.ok(gate.wildcardProblems([]).length > 0);
  }
  const gate = new Gate(() => '[]', () => assert.fail('违规时禁止覆盖快照'));
  assert.deepEqual(gate.wildcardProblems([]), []);
  const surface = {
    symbols: () => ['A'],
    wildcards: () => ['src/new.ts -> ./internal.ts'],
    signatures: () => assert.fail('通配违规时先行拒绝'),
  };
  assert.equal(gate.run(['--update-golden'], surface), 1);
});

