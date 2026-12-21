import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { MutationGate } from '../../src/kernel/eval/statistics/mutationGate.ts';
import type { MutationSite } from '../../src/contracts/ports/eval/mutationSite.ts';

/** 造一个最小仓库骨架：一个源文件 + 一个守卫测试。 */
const fixture = (site: MutationSite, cases: number, withToken = true): string => {
  const root = mkdtempSync(join(tmpdir(), 'mutation-gate-'));
  mkdirSync(dirname(join(root, site.source)), { recursive: true });
  mkdirSync(dirname(join(root, site.guardTest)), { recursive: true });
  const source = withToken
    ? site.mutationTarget
    : site.mutationTarget.replace(site.enforcementToken, 'removed');
  writeFileSync(join(root, site.source), `${source}\n`);
  const tests = Array.from({ length: cases }, (_, i) => `test('case ${i}', () => {});`).join('\n');
  writeFileSync(join(root, site.guardTest), tests);
  return root;
};

test('MutationGate：判定标记在 + 守卫充分时通过', () => {
  const site = MutationGate.SITES.find((candidate) => candidate.invariant === 'APPEND_ONLY')!;
  const root = fixture(site, 4);
  const report = MutationGate.check(root);
  const checked = report.sites.find((candidate) => candidate.invariant === 'APPEND_ONLY');
  assert.equal(checked?.ok, true);
  assert.equal(checked?.mutationReady, true);
  assert.equal(checked?.caseCount, 4);
});

test('MutationGate：判定标记缺失 / 守卫被删 / 用例被掏空均判失效', () => {
  const site = MutationGate.SITES.find((candidate) => candidate.invariant === 'APPEND_ONLY')!;
  const noToken = fixture(site, 4, false);
  assert.equal(MutationGate.check(noToken).sites.find((s) => s.invariant === 'APPEND_ONLY')?.tokenFound, false);
  const noGuard = fixture(site, 4);
  rmSync(join(noGuard, site.guardTest));
  assert.equal(MutationGate.check(noGuard).sites.find((s) => s.invariant === 'APPEND_ONLY')?.testExists, false);
  const emptyGuard = fixture(site, 0);
  assert.equal(MutationGate.check(emptyGuard).sites.find((s) => s.invariant === 'APPEND_ONLY')?.ok, false);
});

test('MutationGate：apply 只在目标恰好命中一次时生成变异源码', () => {
  const site = MutationGate.SITES.find((candidate) => candidate.invariant === 'TOOL_CALL_PAIR')!;
  const mutated = MutationGate.apply(site.mutationTarget, site);
  assert.ok(mutated !== undefined);
  assert.notEqual(mutated, site.mutationTarget);
  assert.equal(MutationGate.apply(`${site.mutationTarget}\n${site.mutationTarget}`, site), undefined);
  assert.equal(MutationGate.apply('no target', site), undefined);
  assert.equal(MutationGate.apply('', { ...site, mutationTarget: '' }), undefined);
});

test('MutationGate：真实仓库的关键域变异锚点全部就绪且名称唯一', () => {
  const report = MutationGate.check(process.cwd());
  assert.equal(report.ok, true, JSON.stringify(report.sites));
  assert.equal(report.sites.length, 16);
  assert.equal(new Set(report.sites.map((site) => site.invariant)).size, report.sites.length);
  assert.deepEqual(
    [...new Set(report.sites.map((site) => site.invariant.split(':')[0]))].sort(),
    ['APPEND_ONLY', 'APPROVAL', 'COMPACTION_DETERMINISM', 'RECEIPT_CHAIN_LINEAR', 'STORAGE_APPEND', 'TOOL_CALL_PAIR'],
  );
});
