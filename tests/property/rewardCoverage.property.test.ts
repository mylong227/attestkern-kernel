/**
 * 属性判据：覆盖率计量（计数自洽 / 差分可加 / fail-closed 归口）。
 *
 * 覆盖率是 RLVR 信号可信度的分母；它必须是**真实统计**，不能靠口径漂移凑数。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  COVERAGE_THRESHOLD,
  RewardCoverageMeter,
} from '../../src/kernel/evolution/rewardCoverageMeter.ts';
import { property } from './harness.ts';

test('math.coverage.counts：样本/可验证/覆盖率三者自洽', () => {
  property('覆盖率计数', 0xc0a1, 100, (random) => {
    const meter = new RewardCoverageMeter();
    const count = random.int(0, 50);
    let verified = 0;
    for (let index = 0; index < count; index += 1) {
      const ok = random.bool();
      if (ok) verified += 1;
      meter.record({ reward: ok ? 1 : 0, verifiable: ok, reason: ok ? 'verified' : 'unverifiable' });
    }
    const snapshot = meter.snapshot();
    assert.equal(snapshot.samples, count);
    assert.equal(snapshot.verified, verified);
    const report = meter.report();
    assert.equal(report.coverage, count === 0 ? 0 : verified / count);
    assert.equal(report.unverifiable, count - verified);
    assert.equal(report.honestNote.includes('不得声称'), report.coverage < COVERAGE_THRESHOLD);
  });
});

test('math.coverage.delta：轮次差分非负且与两次快照一致', () => {
  property('覆盖率差分', 0xc0a2, 100, (random) => {
    const meter = new RewardCoverageMeter();
    for (let index = 0; index < random.int(0, 20); index += 1) {
      meter.record({ reward: 1, verifiable: random.bool(), reason: 'r' });
    }
    const before = meter.snapshot();
    let added = 0;
    let addedVerified = 0;
    for (let index = 0; index < random.int(0, 20); index += 1) {
      const ok = random.bool();
      added += 1;
      if (ok) addedVerified += 1;
      meter.record({ reward: ok ? 1 : 0, verifiable: ok, reason: 'r' });
    }
    const delta = meter.reportDelta(before);
    assert.equal(delta.samples, added);
    assert.equal(delta.verified, addedVerified);
  });
});

test('math.coverage.failclosed：探针抛错归为不可验证且 reward=0', async () => {
  const verdict = await RewardCoverageMeter.verdictOf(
    {
      verify: async () => {
        throw new Error('probe boom');
      },
    },
    {},
  );
  assert.equal(verdict.verifiable, false);
  assert.equal(verdict.reward, 0);
  assert.match(verdict.reason, /unverifiable:throw/);
});
