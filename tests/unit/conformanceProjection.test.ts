import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConformanceProjection } from '../../src/kernel/eval/conformanceProjection.ts';
import { ConformanceBaselineGuard } from '../../src/kernel/eval/conformanceBaselineGuard.ts';
import type { ConformanceCheck } from '../../src/contracts/ports/eval/conformanceCheck.ts';

const HASH = 'a'.repeat(64);
const REQ = '2026-07-28';

test('官方 checks 投影：SUCCESS→true，FAILURE/WARNING→false，INFO 不投影', () => {
  const checks: ConformanceCheck[] = [
    { id: 'a', status: 'SUCCESS' },
    { id: 'b', status: 'FAILURE' },
    { id: 'c', status: 'WARNING' },
    { id: 'd', status: 'INFO' },
  ];
  const obs = ConformanceProjection.project(checks, REQ, HASH);
  assert.deepEqual(obs.results, { a: true, b: false, c: false });
});

test('投影 + 守卫：预期失败确实失败 → ok', () => {
  const checks: ConformanceCheck[] = [
    { id: 'server-info', status: 'SUCCESS' },
    { id: 'resources-subscribe', status: 'FAILURE' },
  ];
  const obs = ConformanceProjection.project(checks, REQ, HASH);
  const report = ConformanceBaselineGuard.compare(
    { requirementSet: REQ, requirementsHash: HASH, expectedFailures: ['resources-subscribe'] },
    obs,
  );
  assert.equal(report.ok, true);
  assert.equal(report.expectedFailuresConfirmed, 1);
});

test('预期失败项通过 → expected-failure-passed（基线腐化检出）', () => {
  const checks: ConformanceCheck[] = [{ id: 'x', status: 'SUCCESS' }];
  const obs = ConformanceProjection.project(checks, REQ, HASH);
  const report = ConformanceBaselineGuard.compare(
    { requirementSet: REQ, requirementsHash: HASH, expectedFailures: ['x'] },
    obs,
  );
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((p) => p.code === 'expected-failure-passed'));
});

test('重复 check id 按 AND 合并：任一失败即失败，全部通过才通过', () => {
  const failed = ConformanceProjection.project([
    { id: 'meta', status: 'SUCCESS' },
    { id: 'meta', status: 'FAILURE' },
    { id: 'ok', status: 'SUCCESS' },
    { id: 'ok', status: 'SUCCESS' },
  ], REQ, HASH);
  assert.deepEqual(failed.results, { meta: false, ok: true });
});

test('形状非法（非数组 / 缺 id / 全 INFO / 坏哈希）→ TypeError', () => {
  assert.throws(() => ConformanceProjection.project(null as never, REQ, HASH), TypeError);
  assert.throws(() => ConformanceProjection.project([{ status: 'SUCCESS' }] as never, REQ, HASH), TypeError);
  assert.throws(() => ConformanceProjection.project([{ id: 'i', status: 'INFO' }], REQ, HASH), TypeError);
  assert.throws(() => ConformanceProjection.project([{ id: 'x', status: 'SUCCESS' }], REQ, 'bad'), TypeError);
});

test('明确的 SKIPPED 不计分，未知状态不能静默丢失', () => {
  const checks: ConformanceCheck[] = [
    { id: 'ok', status: 'SUCCESS' },
    { id: 'weird', status: 'SKIPPED' },
  ];
  const obs = ConformanceProjection.project(checks, REQ, HASH);
  assert.deepEqual(obs.results, { ok: true });
  assert.throws(() => ConformanceProjection.project([...checks, { id: 'other', status: 'UNKNOWN' }], REQ, HASH), TypeError);
  assert.throws(() => ConformanceProjection.project([{ id: 'other', status: null as never }], REQ, HASH), TypeError);
});
