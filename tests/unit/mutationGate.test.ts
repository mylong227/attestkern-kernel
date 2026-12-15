import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { MutationGate } from '../../src/kernel/eval/statistics/mutationGate.ts';

/** 造一个最小仓库骨架：一个源文件 + 一个守卫测试。 */
const fixture = (token: string, cases: number): string => {
  const root = mkdtempSync(join(tmpdir(), 'mutation-gate-'));
  mkdirSync(join(root, 'src/kernel/core'), { recursive: true });
  mkdirSync(join(root, 'tests/contract'), { recursive: true });
  writeFileSync(join(root, 'src/kernel/core/appendOnlyEventLog.ts'), `// ${token}\n`);
  const tests = Array.from({ length: cases }, (_, i) => `test('case ${i}', () => {});`).join('\n');
  writeFileSync(join(root, 'tests/contract/eventOrdering.test.ts'), tests);
  return root;
};

test('MutationGate：判定标记在 + 守卫充分时通过', () => {
  const root = fixture('Number.isInteger(size)', 2);
  const report = MutationGate.check(root);
  const site = report.sites.find((s) => s.invariant === 'APPEND_ONLY');
  assert.equal(site?.ok, true);
  assert.equal(site?.caseCount, 2);
});

test('MutationGate：判定标记缺失 / 守卫被删 / 用例被掏空均判失效', () => {
  const noToken = fixture('nothing-here', 2);
  assert.equal(MutationGate.check(noToken).sites.find((s) => s.invariant === 'APPEND_ONLY')?.tokenFound, false);
  const noGuard = fixture('Number.isInteger(size)', 2);
  rmSync(join(noGuard, 'tests/contract/eventOrdering.test.ts'));
  assert.equal(MutationGate.check(noGuard).sites.find((s) => s.invariant === 'APPEND_ONLY')?.testExists, false);
  const emptyGuard = fixture('Number.isInteger(size)', 0);
  assert.equal(MutationGate.check(emptyGuard).sites.find((s) => s.invariant === 'APPEND_ONLY')?.ok, false);
});

test('MutationGate：真实仓库四锚点全部存活', () => {
  const report = MutationGate.check(process.cwd());
  assert.equal(report.ok, true, JSON.stringify(report.sites));
  assert.equal(report.sites.length, 4);
});
