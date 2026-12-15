import assert from 'node:assert/strict';
import { test } from 'vitest';
import { PairedSignificanceTest } from '../../src/kernel/eval/statistics/pairedSignificanceTest.ts';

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
  assert.deepEqual(PairedSignificanceTest.compare([1, 0], [1]).reasons, ['LENGTH_MISMATCH']);
  assert.deepEqual(PairedSignificanceTest.compare([1, 2], [1, 0]).reasons, ['NOT_BINARY']);
  assert.deepEqual(PairedSignificanceTest.compare([1, 0], [0, 1], 1.5).reasons, ['INVALID_ALPHA']);
  const bad = PairedSignificanceTest.compare([1, 0], [0, 1]);
  assert.equal(bad.pValue, 1);
  assert.equal(bad.significant, false);
});
