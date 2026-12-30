import assert from 'node:assert/strict';
import { test } from 'vitest';
import { PairedEffectSizeEstimator } from '../../src/kernel/eval/statistics/pairedEffectSizeEstimator.ts';
import { EvalReleaseGate } from '../../src/kernel/eval/statistics/evalReleaseGate.ts';

test('正负方向完全抵消时均值为零且方差非零，无效随机种子回到可复算的默认区间', () => {
  const baseline = [0, 1, 0.5, 0.5];
  const candidate = [1, 0, 0, 1];
  const result = PairedEffectSizeEstimator.estimate(baseline, candidate);
  assert.equal(result.cohensDz, 0);
  assert.equal(result.tStatistic, 0);
  assert.equal(result.tPValue, 1);
  assert.equal(result.cliffsDelta, 0);
  assert.ok(result.cohensDzCI[0] < 0 && result.cohensDzCI[1] > 0);
  assert.deepEqual(PairedEffectSizeEstimator.estimate(baseline, candidate, Number.NaN), result);
});

test("Cohen's dz 与 Cliff's delta 手工计算一致，区间包含点估计", () => {
  const baseline = [0, 0, 0, 1, 1];
  const candidate = [1, 1, 0, 1, 0];
  const diffs = [1, 1, 0, 0, -1];
  const mean = diffs.reduce((sum, value) => sum + value, 0) / diffs.length;
  const sd = Math.sqrt(diffs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (diffs.length - 1));
  const result = PairedEffectSizeEstimator.estimate(baseline, candidate, 7);
  assert.ok(Math.abs(result.cohensDz - mean / sd) < 1e-12);
  assert.equal(result.cliffsDelta, (2 - 1) / 5);
  assert.equal(result.n, 5);
  assert.ok(result.cohensDzCI[0] <= result.cohensDz && result.cohensDz <= result.cohensDzCI[1]);
  assert.ok(result.cliffsDeltaCI[0] <= result.cliffsDelta && result.cliffsDelta <= result.cliffsDeltaCI[1]);
});

test("配对 t 检验：大差异 p 值更小、全平局 p=1、同分布确定性可复算", () => {
  const baseline = Array.from({ length: 30 }, () => 0.5);
  // t 对幅度等比缩放不变，故固定增量 0.4、改变胜出比例：5 胜 vs 25 胜。
  const small = Array.from({ length: 30 }, (_, index) => (index < 5 ? 0.9 : 0.5));
  const large = Array.from({ length: 30 }, (_, index) => (index < 25 ? 0.9 : 0.5));
  const smallResult = PairedEffectSizeEstimator.estimate(baseline, small, 1);
  const largeResult = PairedEffectSizeEstimator.estimate(baseline, large, 1);
  assert.ok(largeResult.tPValue < smallResult.tPValue, '差异越大 t 检验越显著');
  assert.ok(largeResult.tPValue < 0.05);
  assert.equal(PairedEffectSizeEstimator.estimate(baseline, baseline, 1).tPValue, 1);
  const first = PairedEffectSizeEstimator.estimate(baseline, small, 42);
  const second = PairedEffectSizeEstimator.estimate(baseline, small, 42);
  assert.deepEqual(first, second, '固定种子必须逐字可复算');
});

test("t 分布尾概率与已知值一致（df=1 柯西分布：t=1 → 双尾 p=0.5）", () => {
  const baseline = [0, 0];
  const candidate = [0, 1];
  // 差值 [0,1]：mean=0.5, sd=√0.5, t=1, df=1；柯西分布 P(|T|>1)=0.5。
  const result = PairedEffectSizeEstimator.estimate(baseline, candidate, 1);
  assert.ok(Math.abs(result.tStatistic - 1) < 1e-12);
  assert.ok(Math.abs(result.tPValue - 0.5) < 1e-9);
});

test("非法输入与单点样本 fail-closed，不伪造有效幅度", () => {
  assert.deepEqual(PairedEffectSizeEstimator.estimate([1, 0], [1]).reasons, ['LENGTH_MISMATCH']);
  assert.deepEqual(PairedEffectSizeEstimator.estimate([], []).reasons, ['EMPTY_SAMPLE']);
  assert.deepEqual(PairedEffectSizeEstimator.estimate([1, 2], [1, 0]).reasons, ['NOT_RATE']);
  const single = PairedEffectSizeEstimator.estimate([0.3], [0.7]);
  assert.equal(single.n, 1);
  assert.ok(single.reasons.includes('INSUFFICIENT_FOR_INTERVAL'));
  assert.equal(single.tPValue, 1);
});

test("EvalReleaseGate 输出效应量，幅度与显著性并列可审计", () => {
  // 用有方差的差值序列（全同向时 sd=0，t 检验数学上退化，估计器标注不可判定而非伪造）。
  const tasks = Array.from({ length: 30 }, (_, index) => ({
    baseline: [0, 0, 0, 0, 0],
    candidate: index % 2 === 0 ? [1, 1, 1, 1, 1] : [1, 1, 1, 1, 0],
  }));
  const verdict = EvalReleaseGate.evaluate(tasks);
  assert.ok(verdict.effectSize.cliffsDelta > 0);
  assert.ok(verdict.effectSize.cohensDz > 0);
  assert.ok(verdict.effectSize.cohensDzCI[0] <= verdict.effectSize.cohensDz);
  assert.ok(verdict.effectSize.tPValue <= 0.05);
  assert.equal(verdict.verdict, 'pass');
  const invalid = EvalReleaseGate.evaluate([]);
  assert.equal(invalid.effectSize.n, 0);
  assert.deepEqual(invalid.effectSize.reasons, ['EMPTY_SAMPLES']);
});
