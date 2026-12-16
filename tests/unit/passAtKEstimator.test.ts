import assert from 'node:assert/strict';
import { test } from 'vitest';
import { PassAtKEstimator } from '../../src/kernel/eval/statistics/passAtKEstimator.ts';

test('PassAtKEstimator：pass@k/pass^k 与 τ-bench 无偏公式一致', () => {
  // n=5, c=3, k=2: pass@2 = 1 - C(2,2)/C(5,2) = 1 - 1/10 = 0.9；pass^2 = C(3,2)/C(5,2) = 3/10。
  const est = PassAtKEstimator.estimate(3, 5, 2);
  assert.equal(est.n, 5);
  assert.equal(est.passAt1, 3 / 5);
  assert.ok(Math.abs(est.passAtK - 0.9) < 1e-12, `pass@2=${String(est.passAtK)}`);
  assert.ok(Math.abs(est.passPowK - 0.3) < 1e-12, `pass^2=${String(est.passPowK)}`);
});

test('PassAtKEstimator：k=1 退化为 pass@1；k>n 与非法输入 fail-closed', () => {
  const one = PassAtKEstimator.estimate(4, 10, 1);
  assert.ok(Math.abs(one.passAtK - 0.4) < 1e-12);
  assert.ok(Math.abs(one.passPowK - 0.4) < 1e-12);
  assert.deepEqual(
    PassAtKEstimator.estimate(4, 3, 2),
    { n: 0, successes: 0, passAt1: 0, k: 2, passAtK: 0, passPowK: 0 },
  );
  assert.deepEqual(
    PassAtKEstimator.estimate(4, 10, 11),
    { n: 0, successes: 0, passAt1: 0, k: 11, passAtK: 0, passPowK: 0 },
  );
  assert.equal(PassAtKEstimator.estimate(0, 10, 5).passAtK, 0);
  assert.equal(PassAtKEstimator.estimate(0, 0, 3).passAt1, 0);
  assert.equal(PassAtKEstimator.estimate(2, 10, -1).passAtK, 0);
});

test('PassAtKEstimator：全成功时 pass^k=1，夹在 [0,1]', () => {
  const full = PassAtKEstimator.estimate(10, 10, 5);
  assert.equal(full.passAtK, 1);
  assert.equal(full.passPowK, 1);
  const none = PassAtKEstimator.estimate(0, 10, 5);
  assert.equal(none.passPowK, 0);
  assert.ok(PassAtKEstimator.sufficient(30));
  assert.equal(PassAtKEstimator.sufficient(29), false);
});
