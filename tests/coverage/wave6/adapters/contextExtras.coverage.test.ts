/**
 * wave6 / cov-v：上下文缓存的防御分支——语料索引后台预热失败、遍历闸门、外溢策略、token 校准器。
 *
 * 纯内存 + `attestkern-cov-v-` 临时目录；不触网。
 */
import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { CorpusIndexCache } from '../../../../src/kernel/context/corpusIndexCache.ts';
import { CorpusWalkGate } from '../../../../src/kernel/context/corpusWalker/corpusWalkGate.ts';
import { SpillPolicy } from '../../../../src/kernel/context/spillPolicy.ts';
import { TokenEstimatorCalibrator } from '../../../../src/foundation/tokenEstimatorCalibrator.ts';
import type { WalkState } from '../../../../src/kernel/context/corpusWalker/walkState.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-v-ctx-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CorpusIndexCache：首次预热失败后，下次读取可以重新预热', async () => {
  const root = makeTempDir();
  writeFileSync(join(root, 'entry.ts'), 'export const value = 42;');
  let samples = 0;
  const cache = new CorpusIndexCache({
    idleMs: 0,
    watch: false,
    onSample: () => {
      samples += 1;
      if (samples === 1) throw new Error('warm-boom');
    },
  });
  try {
    assert.equal(cache.get(root), null);
    await setImmediate();
    assert.equal(samples, 1);
    assert.equal(cache.get(root), null);
    await setImmediate();
    assert.equal(samples, 2);
    assert.equal(cache.get(root)?.files[0]?.rel, 'entry.ts');
  } finally {
    cache.dispose();
  }
});

test('CorpusWalkGate：不可读目录返回空表；stat 失败的目录项跳过', () => {
  const root = makeTempDir();
  const gate = new CorpusWalkGate({ readdirSync, lstatSync });
  assert.deepEqual(gate.sortedEntries(join(root, 'missing')), []);
  const state: WalkState = {
    absRoot: root,
    out: [],
    remaining: 10,
    bytesLeft: 1_000,
    bytesTaken: 0,
    maxFileBytes: 1_000,
    truncated: false,
    skippedLarge: 0,
  };
  assert.equal(gate.step(state, root, 'ghost.ts'), 'skip');
  assert.deepEqual(state.out, []);
});

test('SpillPolicy：空内容不外溢；短内容预览原样；UTF-8 续字节边界回退', () => {
  const policy = new SpillPolicy({ maxInlineBytes: 16, previewBytes: 4 });
  assert.equal(policy.needsSpill(undefined), false);
  assert.equal(policy.needsSpill('abc'), false);
  assert.equal(policy.needsSpill('0123456789abcdefg'), true);
  assert.equal(policy.preview('abc'), 'abc');
  // 「读」= e8 af bb：previewBytes=2 落在续字节上 ⇒ 回退到字符起点，不产生半个字符。
  const narrow = new SpillPolicy({ maxInlineBytes: 16, previewBytes: 2 });
  assert.equal(narrow.preview('读取'), '');
  assert.equal(policy.byteLength('读'), 3);
});

test('TokenEstimatorCalibrator：非法样本忽略 / 有界环 / 样本不足与非法因子回落 1', () => {
  const calibrator = new TokenEstimatorCalibrator(2);
  calibrator.observe({ estimated: 0, actual: 10 });
  calibrator.observe({ estimated: Number.NaN, actual: 10 });
  calibrator.observe({ estimated: 10, actual: -1 });
  assert.equal(calibrator.report().samples, 0);
  assert.equal(calibrator.thresholdRatio(), 1, '无样本回落 1');

  calibrator.observe({ estimated: 10, actual: 12 });
  calibrator.observe({ estimated: 20, actual: 25 });
  calibrator.observe({ estimated: 30, actual: 33 });
  assert.equal(calibrator.report().samples, 2, '超出上限丢最旧');
  assert.equal(calibrator.thresholdRatio(5), 1, '样本不足回落 1');
  const ratio = calibrator.thresholdRatio(1);
  assert.ok(ratio >= 0.67 && ratio <= 1.5);
  assert.equal(calibrator.report().medianErrorPct >= 0, true);
});
