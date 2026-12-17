import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ConformanceBaseline } from '../../src/contracts/ports/eval/conformanceBaseline.ts';
import type { ConformanceObservation } from '../../src/contracts/ports/eval/conformanceObservation.ts';
import { ConformanceBaselineGuard } from '../../src/kernel/eval/conformanceBaselineGuard.ts';

const baseline: ConformanceBaseline = {
  requirementSet: '2026-07-28',
  requirementsHash: 'a'.repeat(64),
  expectedFailures: ['x-1', 'x-2'],
};

const observation = (results: Record<string, boolean>, overrides: Partial<ConformanceObservation> = {}): ConformanceObservation => ({
  requirementSet: '2026-07-28',
  requirementsHash: 'a'.repeat(64),
  results,
  ...overrides,
});

test('P1-D 基线一致：预期失败项确实失败、其余通过 → ok', () => {
  const report = ConformanceBaselineGuard.compare(baseline, observation({ 'x-1': false, 'x-2': false, ok: true }));
  assert.equal(report.ok, true);
  assert.deepEqual(report.problems, []);
  assert.equal(report.expectedFailuresConfirmed, 2);
  assert.equal(report.checks, 3);
});

test('P1-D 预期失败项若通过 → expected-failure-passed（基线过期即失败）', () => {
  const report = ConformanceBaselineGuard.compare(baseline, observation({ 'x-1': true, 'x-2': false }));
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((p) => p.code === 'expected-failure-passed' && p.check === 'x-1'));
  assert.equal(report.expectedFailuresConfirmed, 1);
});

test('P1-D 基线外失败 → unexpected-failure（新回归）', () => {
  const report = ConformanceBaselineGuard.compare(baseline, observation({ 'x-1': false, 'x-2': false, 'new-1': false }));
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((p) => p.code === 'unexpected-failure' && p.check === 'new-1'));
});

test('P1-D 要求集版本/哈希不符 → 基线不可沿用', () => {
  const version = ConformanceBaselineGuard.compare(baseline, observation({ 'x-1': false, 'x-2': false }, { requirementSet: '2027-03-30' }));
  assert.ok(version.problems.some((p) => p.code === 'requirement-set-mismatch'));
  const hash = ConformanceBaselineGuard.compare(baseline, observation({ 'x-1': false, 'x-2': false }, { requirementsHash: 'b'.repeat(64) }));
  assert.ok(hash.problems.some((p) => p.code === 'requirements-hash-mismatch'));
});

test('P1-D 缺失检查项与重复基线项均 fail-closed', () => {
  const incomplete = ConformanceBaselineGuard.compare(
    { ...baseline, requiredChecks: { scenario: ['ok', 'x-1', 'x-2'] } },
    observation({ 'x-1': false, 'x-2': false }),
  );
  assert.ok(incomplete.problems.some((p) => p.code === 'missing-check' && p.check === 'ok'));
  const missing = ConformanceBaselineGuard.compare(baseline, observation({ 'x-1': false }));
  assert.ok(missing.problems.some((p) => p.code === 'missing-check' && p.check === 'x-2'));
  const dup = ConformanceBaselineGuard.compare(
    { ...baseline, expectedFailures: ['x-1', 'x-1'] },
    observation({ 'x-1': false }),
  );
  assert.ok(dup.problems.some((p) => p.code === 'invalid-input'));
});
