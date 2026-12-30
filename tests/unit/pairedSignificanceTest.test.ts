import assert from 'node:assert/strict';
import { test } from 'vitest';
import { PairedSignificanceTest } from '../../src/kernel/eval/statistics/pairedSignificanceTest.ts';

test('配对符号检验和符号秩检验均拒绝零样本和非法成功率，不发布显著结论', () => {
  for (const compare of [PairedSignificanceTest.compareRates, PairedSignificanceTest.compareWilcoxonRates]) {
    for (const [before, after, reason] of [
      [[], [], 'EMPTY_SAMPLE'],
      [[-0.1], [1], 'NOT_RATE'],
      [[0], [Number.NaN], 'NOT_RATE'],
    ] as const) {
      const result = compare(before, after);
      assert.ok(result.reasons.includes(reason));
      assert.equal(result.totalPairs, 0);
      assert.equal(result.pValue, 1);
      assert.equal(result.sufficient, false);
      assert.equal(result.significant, false);
    }
    for (const threshold of [-1, 0.5]) {
      const bad = compare([0, 1], [1, 1], 0.05, threshold);
      assert.ok(bad.reasons.includes('INVALID_MINIMUM_N'));
      assert.equal(bad.significant, false);
      assert.equal(bad.sufficient, false);
    }
  }
});

test('PairedSignificanceTest：完全一致时 p=1、delta=0、不显著', () => {
  const same = [1, 0, 1, 1, 0, 1, 0, 0, 1, 1];
  const result = PairedSignificanceTest.compare(same, [...same], 0.05, 5);
  assert.equal(result.n, 0);
  assert.equal(result.totalPairs, 10);
  assert.equal(result.pValue, 1);
  assert.equal(result.delta, 0);
  assert.equal(result.significant, false);
  assert.equal(result.sufficient, true);
});

test('PairedSignificanceTest：候选全胜时符号检验显著且 delta>0', () => {
  const baseline = Array.from({ length: 30 }, () => 0);
  const candidate = Array.from({ length: 30 }, () => 1);
  const result = PairedSignificanceTest.compare(baseline, candidate, 0.05, 20);
  assert.equal(result.n, 30);
  assert.equal(result.delta, 1);
  assert.ok(result.pValue < 0.05);
  assert.equal(result.significant, true);
  assert.equal(result.sufficient, true);
});

test('PairedSignificanceTest：候选全败时 delta<0 且显著（供门禁判 fail）', () => {
  const baseline = Array.from({ length: 30 }, () => 1);
  const candidate = Array.from({ length: 30 }, () => 0);
  const result = PairedSignificanceTest.compare(baseline, candidate, 0.05, 20);
  assert.equal(result.delta, -1);
  assert.equal(result.significant, true);
});

test('PairedSignificanceTest：长度不符/非 0-1/非法 alpha fail-closed', () => {
  const empty = PairedSignificanceTest.compare([], [], 0.05, 0);
  assert.deepEqual(empty.reasons, ['EMPTY_SAMPLE']);
  assert.equal(empty.delta, 0);
  assert.equal(empty.sufficient, false);
  assert.deepEqual(PairedSignificanceTest.compare([1, 0], [1]).reasons, ['LENGTH_MISMATCH']);
  assert.deepEqual(PairedSignificanceTest.compare([1, 2], [1, 0]).reasons, ['NOT_BINARY']);
  assert.deepEqual(PairedSignificanceTest.compare([1, 0], [0, 1], 1.5).reasons, ['INVALID_ALPHA']);
  assert.deepEqual(PairedSignificanceTest.compare([1, 0], [0, 1], 0.05, -1).reasons, ['INVALID_MINIMUM_N']);
  const bad = PairedSignificanceTest.compare([1, 0], [0, 1]);
  assert.equal(bad.pValue, 1);
  assert.equal(bad.significant, false);
});

test('PairedSignificanceTest：compareRates 按任务配对并接受非 0/1 成功率', () => {
  const baseline = [0.2, 0.4, 1, 0];
  const candidate = [0.6, 0.4, 1, 0];
  const result = PairedSignificanceTest.compareRates(baseline, candidate, 0.05, 4);
  assert.equal(result.n, 1);
  assert.equal(result.totalPairs, 4);
  assert.ok(Math.abs(result.delta - 0.1) < 1e-12);
  assert.equal(result.sufficient, true);
  assert.equal(result.reasons.length, 0);
  assert.deepEqual(
    PairedSignificanceTest.compareRates([1.1], [0.5]).reasons,
    ['NOT_RATE'],
  );
  assert.deepEqual(
    PairedSignificanceTest.compareRates([0.5], [0.5, 0.6]).reasons,
    ['LENGTH_MISMATCH'],
  );
});

test('PairedSignificanceTest：大样本下尾不因 2^-n 下溢而伪造显著性', () => {
  const baseline = Array.from({ length: 1200 }, (_, index) => index % 2);
  const candidate = baseline.map((value) => 1 - value);
  const result = PairedSignificanceTest.compare(baseline, candidate, 0.05, 20);
  assert.equal(result.n, 1200);
  assert.ok(result.pValue > 0.9, `对称大样本 p 应接近 1，实际 ${String(result.pValue)}`);
  assert.equal(result.significant, false);
});
