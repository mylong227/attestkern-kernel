import assert from 'node:assert/strict';
import { test } from 'vitest';
import { BenjaminiHochberg } from '../../src/kernel/eval/statistics/benjaminiHochberg.ts';
import { EvalReleaseGate } from '../../src/kernel/eval/statistics/evalReleaseGate.ts';
import { PairedSignificanceTest } from '../../src/kernel/eval/statistics/pairedSignificanceTest.ts';
import { StratifiedBootstrapEstimator } from '../../src/kernel/eval/statistics/stratifiedBootstrapEstimator.ts';

test('BenjaminiHochberg：q 值单调不减、与输入同序、非法 p 归 1', () => {
  const adj = BenjaminiHochberg.adjust([0.01, 0.04, 0.03, 0.2, Number.NaN, -0.1]);
  assert.equal(adj.m, 6);
  assert.equal(adj.qValues.length, 6);
  assert.equal(adj.qValues[0]!, Math.min(1, 0.01 * 6 / 1));
  assert.equal(adj.qValues[4]!, 1);
  assert.equal(adj.qValues[5]!, 1, '负 p 必须 fail-closed 为 1，不能夹成 0');
  assert.deepEqual(BenjaminiHochberg.adjust([]), { m: 0, qValues: [] });
  // q 值按原始顺序的秩单调：排序后不得递减。
  const sorted = [...adj.qValues].sort((a, b) => a - b);
  assert.ok(sorted.every((value, i) => i === 0 || value >= sorted[i - 1]!));
});

test('EvalReleaseGate：显著改善 pass、显著回退 fail、样本不足 inconclusive', () => {
  const runs = (successes: number): readonly number[] =>
    Array.from({ length: 5 }, (_, index) => (index < successes ? 1 : 0));
  const tasks = (baseline: number, candidate: number, count = 30) =>
    Array.from({ length: count }, () => ({ baseline: runs(baseline), candidate: runs(candidate) }));
  const improved = EvalReleaseGate.evaluate(tasks(0, 1));
  assert.equal(improved.verdict, 'pass');
  assert.equal(improved.baselinePassAtK, 0);
  assert.equal(improved.candidatePassAtK, 1);
  assert.equal(EvalReleaseGate.evaluate(tasks(1, 0)).verdict, 'fail');
  assert.equal(EvalReleaseGate.evaluate(tasks(1, 0, 2)).verdict, 'inconclusive'); // 样本不足
  // 非法输入（长度不等）→ 透传 reasons → inconclusive。
  const invalid = EvalReleaseGate.evaluate([{ baseline: [1, 0, 1], candidate: [1, 0] }]);
  assert.equal(invalid.verdict, 'inconclusive');
  assert.ok(invalid.reasons.includes('INVALID_SAMPLE'));
  const repetitions = EvalReleaseGate.evaluate(
    Array.from({ length: 30 }, () => ({ baseline: [1, 0, 1, 0], candidate: [1, 1, 1, 0] })),
  );
  assert.equal(repetitions.verdict, 'inconclusive');
  assert.ok(repetitions.reasons.includes('INSUFFICIENT_REPETITIONS'));
});

test('EvalReleaseGate：空样本、非法 k/容差/二值/alpha 均 fail-closed', () => {
  assert.ok(EvalReleaseGate.evaluate([]).reasons.includes('EMPTY_SAMPLES'));
  const valid = Array.from({ length: 30 }, () => ({ baseline: [1, 0, 1, 0, 1], candidate: [1, 1, 1, 0, 1] }));
  assert.ok(EvalReleaseGate.evaluate(valid, { k: 0 }).reasons.includes('INVALID_K'));
  assert.ok(EvalReleaseGate.evaluate(valid, { k: 1.5 }).reasons.includes('INVALID_K'));
  assert.ok(EvalReleaseGate.evaluate(valid, { tolerance: -0.1 }).reasons.includes('INVALID_TOLERANCE'));
  assert.ok(EvalReleaseGate.evaluate(valid, { tolerance: 1.1 }).reasons.includes('INVALID_TOLERANCE'));
  assert.ok(EvalReleaseGate.evaluate([{ baseline: [1, 2], candidate: [1, 0] }]).reasons.includes('INVALID_SAMPLE'));
  const invalidAlpha = EvalReleaseGate.evaluate(valid, { alpha: 0 });
  assert.equal(invalidAlpha.verdict, 'inconclusive');
  assert.ok(invalidAlpha.significance.reasons.includes('INVALID_ALPHA'));
});

test('EvalReleaseGate：畸形任务对象与 options 不触发裸 TypeError', () => {
  const malformedTasks = EvalReleaseGate.evaluate([null as unknown as Parameters<typeof EvalReleaseGate.evaluate>[0][number]]);
  assert.equal(malformedTasks.verdict, 'inconclusive');
  assert.ok(malformedTasks.reasons.includes('INVALID_SAMPLE'));
  const missingCandidate = EvalReleaseGate.evaluate([{ baseline: [1, 0] } as never]);
  assert.ok(missingCandidate.reasons.includes('INVALID_SAMPLE'));
  const valid = Array.from({ length: 30 }, () => ({ baseline: [1, 0, 1, 0, 1], candidate: [1, 1, 1, 1, 1] }));
  const badOptions = EvalReleaseGate.evaluate(valid, null as unknown as Parameters<typeof EvalReleaseGate.evaluate>[1]);
  assert.equal(badOptions.verdict, 'inconclusive');
  assert.ok(badOptions.reasons.includes('INVALID_OPTIONS'));
  const badOptionType = EvalReleaseGate.evaluate(valid, { alpha: '0.05' } as never);
  assert.ok(badOptionType.reasons.includes('INVALID_OPTIONS'));
});

test('EvalReleaseGate：无实质回退 pass，未显著回退 conditional', () => {
  const baseline = [1, 1, 1, 1, 1];
  const candidate = [1, 1, 1, 1, 0];
  const identical = Array.from({ length: 30 }, () => ({ baseline, candidate: baseline }));
  assert.equal(EvalReleaseGate.evaluate(identical).verdict, 'pass');
  // 5 个任务各退一次但未达显著；每任务 pass^k 下降超过 2% 容差 → conditional。
  const slightlyWorse = Array.from({ length: 30 }, (_, index) => ({
    baseline,
    candidate: index < 5 ? candidate : baseline,
  }));
  const verdict = EvalReleaseGate.evaluate(slightlyWorse);
  assert.equal(verdict.verdict, 'conditional');
  assert.equal(verdict.significance.significant, false);
});

test('EvalReleaseGate：均值显著提升不得掩盖 pass^k 可靠性回退', () => {
  const tasks = Array.from({ length: 30 }, (_, index) =>
    index < 22
      ? { baseline: [0, 0, 0, 0, 0], candidate: [1, 0, 0, 0, 0] }
      : { baseline: [1, 1, 1, 1, 1], candidate: [1, 1, 1, 1, 0] });
  const verdict = EvalReleaseGate.evaluate(tasks);
  assert.equal(verdict.significance.significant, true);
  assert.ok(verdict.significance.delta > 0);
  assert.ok(verdict.candidatePassPowK < verdict.baselinePassPowK - 0.02);
  assert.equal(verdict.verdict, 'conditional');
  assert.ok(verdict.reasons.includes('SIGNIFICANT_IMPROVEMENT_WITH_RELIABILITY_REGRESSION'));
});

test('EvalReleaseGate：报告门禁强制 held-out 分离、可复现元数据和成本/延迟预算', () => {
  const tasks = Array.from({ length: 30 }, () => ({ baseline: [1, 0, 1, 0, 1], candidate: [1, 1, 1, 1, 1] }));
  const provenance = {
    baselineModel: 'baseline',
    candidateModel: 'candidate',
    harness: 'vitest',
    containerDigest: 'a'.repeat(64),
    seed: 7,
    publicDatasetDigest: 'b'.repeat(64),
    heldOutDatasetDigest: 'c'.repeat(64),
    budgetUsd: 10,
    candidateCostUsd: 4,
    maxP95WallMs: 5_000,
    p95WallMs: 2_000,
  };
  const evidence = {
    trajectories: tasks.map((_, index) => ({ taskId: `task-${String(index)}`, calls: [], rules: {} })),
  };
  const report = { version: 2 as const, tasks, options: { k: 5 }, provenance, evidence };
  assert.equal(EvalReleaseGate.evaluateReport(report).verdict, 'pass');
  for (const candidateModel of ['baseline', ' baseline ']) {
    const duplicate = EvalReleaseGate.evaluateReport({ ...report, provenance: { ...provenance, candidateModel } });
    assert.deepEqual(duplicate.reasons, ['SINGLE_MODEL']);
    assert.equal(duplicate.verdict, 'inconclusive');
  }
  assert.deepEqual(EvalReleaseGate.evaluateReport({ version: 2, tasks, provenance, evidence }),
    EvalReleaseGate.evaluate(tasks, { seed: provenance.seed }));
  assert.deepEqual(EvalReleaseGate.evaluateReport({ ...report, options: { seed: -1 } }).reasons, ['INVALID_SEED']);
  assert.deepEqual(EvalReleaseGate.evaluateReport({ ...report, options: null }).reasons, ['INVALID_OPTIONS']);
  assert.equal(EvalReleaseGate.evaluateReport(null).verdict, 'inconclusive');
  assert.ok(EvalReleaseGate.evaluateReport({ ...report, version: 1 }).reasons.includes('INVALID_REPORT'));
  assert.ok(EvalReleaseGate.evaluateReport({
    ...report, provenance: { ...provenance, heldOutDatasetDigest: provenance.publicDatasetDigest },
  }).reasons.includes('DATASET_REUSE'));
  assert.ok(EvalReleaseGate.evaluateReport({
    ...report, provenance: { ...provenance, candidateCostUsd: 11 },
  }).reasons.includes('COST_BUDGET_EXCEEDED'));
  assert.ok(EvalReleaseGate.evaluateReport({
    ...report, provenance: { ...provenance, p95WallMs: 5_001 },
  }).reasons.includes('LATENCY_BUDGET_EXCEEDED'));
  assert.ok(EvalReleaseGate.evaluateReport({
    ...report, provenance: { ...provenance, seed: -1 },
  }).reasons.includes('INVALID_PROVENANCE'));
});

test('分层评估拒绝被总体改善掩盖的回退，失败和恢复标签按任务计数', () => {
  const success = [1, 1, 1, 1, 1];
  const failure = [0, 0, 0, 0, 0];
  const tasks = [
    ...Array.from({ length: 60 }, () => ({ stratum: ' ', baseline: failure, candidate: success })),
    ...Array.from({ length: 30 }, () => ({
      stratum: ' critical ', baseline: success, candidate: failure,
      failureClass: 'timeout' as const, recoveryLabel: 'safe-retry' as const,
    })),
  ];
  const result = EvalReleaseGate.evaluate(tasks, { seed: 0 });
  assert.ok(result.significance.delta > 0);
  assert.equal(result.verdict, 'fail');
  assert.deepEqual(result.reasons, ['STRATUM_SIGNIFICANT_REGRESSION']);
  assert.deepEqual(result.strata.map(({ stratum, taskCount }) => [stratum, taskCount]), [['all', 60], ['critical', 30]]);
  assert.equal(result.failureTaxonomy.timeout, 30);
  assert.equal(result.failureTaxonomy.unknown, 0);
  assert.equal(result.recoveryLabels['safe-retry'], 30);
  assert.equal(result.recoveryLabels['no-retry'], 0);
  assert.deepEqual(result.confidenceIntervals.deltaRate, [1 / 3, 1 / 3]);
});

test('分层重采样对空样本或非法 k 返回零区间，非有限种子回落到默认序列', () => {
  const tasks = [0, 1, 1].map((value) => ({ baseline: [1], candidate: [value] }));
  const empty = StratifiedBootstrapEstimator.estimate([], 1);
  assert.deepEqual(empty.deltaRate, [0, 0]);
  assert.deepEqual(StratifiedBootstrapEstimator.estimate(tasks, 0), empty);
  assert.deepEqual(StratifiedBootstrapEstimator.estimate(tasks, 1.5), empty);
  assert.deepEqual(StratifiedBootstrapEstimator.estimate(tasks, 1, Number.NaN),
    StratifiedBootstrapEstimator.estimate(tasks, 1));
});

test('显著的胜负次数和平均值方向相反时不能判定改善或回退', () => {
  const runs = (n: number) => Array.from({ length: 100 }, (_, index) => Number(index < n));
  const losses = Array.from({ length: 20 }, (_, index) =>
    index === 0 ? { baseline: runs(0), candidate: runs(100) } : { baseline: runs(1), candidate: runs(0) });
  for (const tasks of [losses, losses.map(({ baseline, candidate }) => ({ baseline: candidate, candidate: baseline }))]) {
    const result = EvalReleaseGate.evaluate(tasks);
    assert.equal(result.verdict, 'inconclusive');
    assert.deepEqual(result.reasons, ['SIGN_MEAN_DIRECTION_CONFLICT']);
  }
  const clean = losses.map(() => ({ baseline: runs(100), candidate: runs(0) }));
  assert.deepEqual(EvalReleaseGate.evaluate(clean).reasons, ['SIGNIFICANT_REGRESSION']);
  const mixed = [...losses.map((row) => ({ ...row, stratum: 'risk' })), { baseline: runs(0), candidate: runs(100) }];
  assert.deepEqual(EvalReleaseGate.evaluate(mixed).reasons, ['SIGN_MEAN_DIRECTION_CONFLICT']);
});

test('Wilcoxon 符号秩检验：秩不变性、并列与非法输入 fail-closed', () => {
  const baseline = Array.from({ length: 30 }, () => 0.5);
  const small = Array.from({ length: 30 }, () => 0.6);
  const scaled = Array.from({ length: 30 }, () => 0.9);
  const smallResult = PairedSignificanceTest.compareWilcoxonRates(baseline, small);
  const scaledResult = PairedSignificanceTest.compareWilcoxonRates(baseline, scaled);
  assert.equal(scaledResult.pValue, smallResult.pValue, '符号秩只依赖次序，正比例放大不改变 p 值');
  assert.ok(smallResult.significant);
  assert.equal(PairedSignificanceTest.compareWilcoxonRates(baseline, baseline).pValue, 1);
  assert.deepEqual(
    PairedSignificanceTest.compareWilcoxonRates(baseline, small.slice(1)).reasons,
    ['LENGTH_MISMATCH'],
  );
  assert.ok(EvalReleaseGate.evaluate(baseline.map((value) => ({ baseline: [value], candidate: [value] })))
    .wilcoxon.pValue === 1);
});

test('发布报告缺证据/失败未分类/轨迹违规均阻断，Wilcoxon 随判定一并输出', () => {
  const tasks = Array.from({ length: 30 }, () => ({
    baseline: [0, 0, 0, 0, 0],
    candidate: [1, 1, 1, 1, 1],
  }));
  const provenance = {
    baselineModel: 'baseline', candidateModel: 'candidate', harness: 'vitest',
    containerDigest: 'a'.repeat(64), seed: 7,
    publicDatasetDigest: 'b'.repeat(64), heldOutDatasetDigest: 'c'.repeat(64),
    budgetUsd: 10, candidateCostUsd: 4, maxP95WallMs: 5_000, p95WallMs: 2_000,
  };
  const evidence = {
    trajectories: tasks.map((_, index) => ({ taskId: `t-${String(index)}`, calls: [], rules: {} })),
  };
  const report = { version: 2 as const, tasks, provenance, evidence };
  const passed = EvalReleaseGate.evaluateReport(report);
  assert.equal(passed.verdict, 'pass');
  assert.ok(passed.wilcoxon.significant);
  assert.deepEqual(EvalReleaseGate.evaluateReport({ ...report, evidence: undefined }).reasons,
    ['MISSING_RELEASE_EVIDENCE']);
  assert.deepEqual(EvalReleaseGate.evaluateReport({
    ...report, evidence: { trajectories: evidence.trajectories.slice(1) },
  }).reasons, ['INCOMPLETE_TRAJECTORY_EVIDENCE']);
  const failedTasks = tasks.map((task) => ({ ...task, candidate: [1, 1, 1, 1, 0] }));
  assert.deepEqual(EvalReleaseGate.evaluateReport({
    ...report, tasks: failedTasks,
  }).reasons, ['INCOMPLETE_FAILURE_TAXONOMY']);
  const classified = failedTasks.map((task) => ({ ...task, failureClass: 'timeout' as const, recoveryLabel: 'safe-retry' as const }));
  const violation = EvalReleaseGate.evaluateReport({
    ...report, tasks: classified,
    evidence: { trajectories: classified.map((_, index) => ({
      taskId: `t-${String(index)}`,
      calls: [{ callId: 'c1', name: 'tool', argsDigest: 'a'.repeat(64) }],
      rules: { maxSteps: 0 },
    })) },
  });
  assert.ok(violation.reasons.includes('TRAJECTORY_RULE_VIOLATION'));
  assert.equal(violation.verdict, 'fail');
});
