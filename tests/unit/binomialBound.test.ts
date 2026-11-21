import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BinomialBound } from '../../scripts/eval/lib/binomialBound.mjs';

test('Wilson 上界：0/500 约 0.76%，0/50 约 7.1%', () => {
  const big = BinomialBound.wilsonUpper(0, 500);
  const small = BinomialBound.wilsonUpper(0, 50);
  assert.ok(big > 0.006 && big < 0.009, `0/500 上界异常：${String(big)}`);
  assert.ok(small > 0.06 && small < 0.08, `0/50 上界异常：${String(small)}`);
  assert.ok(small > big, '样本越小上界越宽');
});

test('Wilson 上界：边界与单调性', () => {
  assert.equal(BinomialBound.wilsonUpper(500, 500), 1);
  assert.ok(BinomialBound.wilsonUpper(1, 500) > BinomialBound.wilsonUpper(0, 500));
  assert.equal(BinomialBound.ruleOfThree(500), 0.006);
});

test('Wilson 上界：非法输入 fail-closed', () => {
  assert.throws(() => BinomialBound.wilsonUpper(1, 0), /trials/u);
  assert.throws(() => BinomialBound.wilsonUpper(-1, 10), /failures/u);
  assert.throws(() => BinomialBound.wilsonUpper(11, 10), /failures/u);
  assert.throws(() => BinomialBound.wilsonUpper(0, 10, 0), /z/u);
});
