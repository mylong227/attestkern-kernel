import assert from 'node:assert/strict';
import { test } from 'vitest';
import { BinomialIntervalEstimator } from '../../src/kernel/eval/statistics/binomialIntervalEstimator.ts';

test('BinomialIntervalEstimator：固定种子可复算、区间有序且不越界', () => {
  const outcomes = Array.from({ length: 40 }, (_, i) => (i < 35 ? 1 : 0));
  const first = BinomialIntervalEstimator.estimate(outcomes);
  const second = BinomialIntervalEstimator.estimate(outcomes);
  assert.deepEqual(first, second);
  assert.equal(first.n, 40);
  assert.equal(first.successes, 35);
  assert.equal(first.passAt1, 35 / 40);
  assert.ok(first.ci95[0]! <= first.passAt1);
  assert.ok(first.ci95[1]! >= first.passAt1);
  assert.ok(first.ci95[0]! >= 0 && first.ci95[1]! <= 1);
  assert.equal(first.sufficient, true);
});

test('BinomialIntervalEstimator：小样本退化为点估计且不声称统计充分', () => {
  assert.deepEqual(BinomialIntervalEstimator.estimate([]), {
    n: 0, successes: 0, passAt1: 0, ci95: [0, 0], sufficient: false,
  });
  assert.deepEqual(BinomialIntervalEstimator.estimate([1]), {
    n: 1, successes: 1, passAt1: 1, ci95: [1, 1], sufficient: false,
  });
  // n<3 退化为点估计；n=5 已走 bootstrap，区间应包住点估计。
  const two = BinomialIntervalEstimator.estimate([1, 0]);
  assert.equal(two.sufficient, false);
  assert.deepEqual(two.ci95, [two.passAt1, two.passAt1]);
  const five = BinomialIntervalEstimator.estimate([1, 0, 1, 1, 0]);
  assert.equal(five.sufficient, false);
  assert.ok(five.ci95[0]! <= five.passAt1 && five.ci95[1]! >= five.passAt1);
});
