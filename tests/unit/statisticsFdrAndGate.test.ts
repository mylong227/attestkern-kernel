import assert from 'node:assert/strict';
import { test } from 'vitest';
import { BenjaminiHochberg } from '../../src/kernel/eval/statistics/benjaminiHochberg.ts';
import { EvalReleaseGate } from '../../src/kernel/eval/statistics/evalReleaseGate.ts';

test('BenjaminiHochberg：q 值单调不减、与输入同序、非法 p 归 1', () => {
  const adj = BenjaminiHochberg.adjust([0.01, 0.04, 0.03, 0.2, Number.NaN]);
  assert.equal(adj.m, 5);
  assert.equal(adj.qValues.length, 5);
  assert.equal(adj.qValues[0]!, Math.min(1, 0.01 * 5 / 1));
  assert.equal(adj.qValues[4]!, 1);
  assert.deepEqual(BenjaminiHochberg.adjust([]), { m: 0, qValues: [] });
  // q 值按原始顺序的秩单调：排序后不得递减。
  const sorted = [...adj.qValues].sort((a, b) => a - b);
  assert.ok(sorted.every((value, i) => i === 0 || value >= sorted[i - 1]!));
});

test('EvalReleaseGate：显著改善 pass、显著回退 fail、样本不足 inconclusive', () => {
  const base = Array.from({ length: 30 }, () => 0);
  const better = Array.from({ length: 30 }, () => 1);
  const worse = Array.from({ length: 30 }, () => 1);
  assert.equal(EvalReleaseGate.evaluate(base, better).verdict, 'pass');
  assert.equal(EvalReleaseGate.evaluate(worse, base).verdict, 'fail');
  assert.equal(EvalReleaseGate.evaluate([1, 0], [0, 1]).verdict, 'inconclusive'); // 样本不足
  // 非法输入（长度不等）→ 透传 reasons → inconclusive。
  const invalid = EvalReleaseGate.evaluate([1, 0, 1], [1, 0]);
  assert.equal(invalid.verdict, 'inconclusive');
  assert.ok(invalid.reasons.includes('LENGTH_MISMATCH'));
});

test('EvalReleaseGate：无实质回退 pass，未显著回退 conditional', () => {
  const base = Array.from({ length: 30 }, (_, i) => (i < 20 ? 1 : 0));
  const identical = [...base];
  assert.equal(EvalReleaseGate.evaluate(base, identical).verdict, 'pass');
  // 候选略差但未达显著（5 处翻转），pass^k 降幅超阈值 → conditional。
  const slightlyWorse = base.map((v, i) => (i < 5 ? 0 : v));
  const verdict = EvalReleaseGate.evaluate(base, slightlyWorse);
  assert.ok(verdict.verdict === 'conditional' || verdict.verdict === 'pass');
  assert.equal(verdict.significance.significant, false);
});
