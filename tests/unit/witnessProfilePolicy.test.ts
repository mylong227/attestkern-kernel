import assert from 'node:assert/strict';
import { test } from 'vitest';
import { WitnessProfilePolicy } from '../../src/receipts.ts';
import type { WitnessProfileRequest } from '../../src/receipts.ts';

const req = (over: Partial<WitnessProfileRequest> = {}): WitnessProfileRequest => ({
  candidate: 'witnessed',
  profile: 'strict',
  hasExternalAnchor: true,
  quorumSafe: true,
  ...over,
});

test('strict + 外部锚 + quorum 安全 → witnessed 原样通过', () => {
  const v = WitnessProfilePolicy.seal(req());
  assert.equal(v.tier, 'witnessed');
  assert.equal(v.downgraded, false);
  assert.deepEqual(v.reasons, []);
});

test('strict 缺外部锚 → witnessed 封顶为 anchored（不可伪造见证档）', () => {
  const v = WitnessProfilePolicy.seal(req({ hasExternalAnchor: false }));
  assert.equal(v.tier, 'anchored');
  assert.equal(v.downgraded, true);
  assert.ok(v.reasons.includes('STRICT_REQUIRES_EXTERNAL_ANCHOR'));
});

test('quorum 不安全 → witnessed 封顶为 anchored，与 profile 无关', () => {
  for (const profile of ['strict', 'balanced'] as const) {
    const v = WitnessProfilePolicy.seal(req({ profile, quorumSafe: false }));
    assert.equal(v.tier, 'anchored');
    assert.ok(v.reasons.includes('QUORUM_UNSAFE'));
  }
});

test('balanced 缺外部锚但 quorum 安全 → 保留 witnessed 且显式标注', () => {
  const v = WitnessProfilePolicy.seal(req({ profile: 'balanced', hasExternalAnchor: false }));
  assert.equal(v.tier, 'witnessed');
  assert.equal(v.downgraded, false);
  assert.ok(v.reasons.includes('BALANCED_WITNESS_WITHOUT_EXTERNAL_ANCHOR'));
});

test('balanced 缺锚 + quorum 不安全 → 仍封顶 anchored（两道封顶叠加）', () => {
  const v = WitnessProfilePolicy.seal(req({ profile: 'balanced', hasExternalAnchor: false, quorumSafe: false }));
  assert.equal(v.tier, 'anchored');
  assert.ok(v.reasons.includes('QUORUM_UNSAFE'));
  assert.ok(!v.reasons.includes('BALANCED_WITNESS_WITHOUT_EXTERNAL_ANCHOR'));
});

test('candidate 非枚举 → self-consistent + INVALID_INPUT（fail-closed）', () => {
  const v = WitnessProfilePolicy.seal(req({ candidate: 'bogus' as never }));
  assert.equal(v.tier, 'self-consistent');
  assert.equal(v.downgraded, false);
  assert.ok(v.reasons.includes('INVALID_INPUT'));
});

test('profile 缺省 / 非法 → strict（fail-closed，不因缺省放宽）', () => {
  const missing = WitnessProfilePolicy.seal({ candidate: 'witnessed', hasExternalAnchor: false, quorumSafe: true } as never);
  assert.equal(missing.profile, 'strict');
  assert.equal(missing.tier, 'anchored');
  assert.deepEqual(missing.reasons, ['STRICT_REQUIRES_EXTERNAL_ANCHOR'], '缺省 profile 合法，不得误标 INVALID_INPUT');
  const bogus = WitnessProfilePolicy.seal(req({ profile: 'bogus' as never, hasExternalAnchor: false }));
  assert.equal(bogus.profile, 'strict');
  assert.equal(bogus.tier, 'anchored');
  assert.ok(bogus.reasons.includes('INVALID_INPUT'));
});

test('anchored candidate 不被 profile 再降级（只封顶 witnessed）', () => {
  for (const profile of ['strict', 'balanced'] as const) {
    const v = WitnessProfilePolicy.seal(req({ candidate: 'anchored', profile, hasExternalAnchor: false, quorumSafe: false }));
    assert.equal(v.tier, 'anchored');
    assert.equal(v.downgraded, false);
  }
});
