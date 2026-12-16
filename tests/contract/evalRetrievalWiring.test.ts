/**
 * 契约测试：P1-F 检索增强 + P1-D conformance 基线经 `@attestkern/kernel/eval` 公开子路径可发现、可构造、可执行。
 *
 * 钉死「声明 → 可用」：情境前缀、RRF 融合、投毒闸门、逐层消融、expected-failures 基线
 * 都从子路径导入，而不是从内部路径——否则公开 API 文档写了却没人能按文档拿到。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  ContextualPrefixBuilder,
  RetrievalFusion,
  RetrievalPoisoningGate,
  RetrievalAblation,
  ConformanceBaselineGuard,
  ConformanceProjection,
} from '../../src/eval.ts';

test('p1f-wiring-eval-retrieval：检索增强四类组件经公开子路径可用', () => {
  const d = { id: 'w1', sessionId: 's', seq: 1, role: 'user' as const, text: 'hello', ts: '2026-12-16T00:00:00Z' };
  const prefix = ContextualPrefixBuilder.build(d);
  assert.match(prefix, /非指令/u);
  const fused = RetrievalFusion.merge([[{ doc: d, score: 1 }]]);
  assert.equal(fused.length, 1);
  const verdicts = RetrievalPoisoningGate.screen([{ id: 'w1', text: 'hello' }]);
  assert.equal(verdicts[0]?.keep, true);
  const report = RetrievalAblation.evaluate([
    { id: 'c', answer: 'hello', lists: [[{ doc: d, score: 1 }]] },
  ]);
  assert.deepEqual(report.rows.map((row) => row.layer), RetrievalAblation.LAYERS);
});

test('p1d-wiring-conformance-baseline：expected-failures 基线守卫经公开子路径可用且可证伪', () => {
  const baseline = {
    requirementSet: '2026-07-28',
    requirementsHash: 'a'.repeat(64),
    expectedFailures: ['x-1'],
  };
  const stable = ConformanceBaselineGuard.compare(baseline, {
    requirementSet: '2026-07-28',
    requirementsHash: 'a'.repeat(64),
    results: { 'x-1': false, ok: true },
  });
  assert.equal(stable.ok, true);
  const stale = ConformanceBaselineGuard.compare(baseline, {
    requirementSet: '2026-07-28',
    requirementsHash: 'a'.repeat(64),
    results: { 'x-1': true },
  });
  assert.equal(stale.ok, false, '预期失败项通过必须判红（基线过期）');
  assert.ok(stale.problems.some((p) => p.code === 'expected-failure-passed'));

  // P1-D 接入骨架：官方 checks 投影器经子路径可用，接真实 TCK 产物后交守卫。
  const observed = ConformanceProjection.project(
    [{ id: 'server-info', status: 'SUCCESS' }, { id: 'x-1', status: 'FAILURE' }],
    '2026-07-28',
    'a'.repeat(64),
  );
  assert.deepEqual(observed.results, { 'server-info': true, 'x-1': false });
  assert.equal(ConformanceBaselineGuard.compare(baseline, observed).ok, true);
});
