import assert from 'node:assert/strict';
import { test } from 'vitest';
import { EvalBudgetProfilePolicy } from '../../src/eval.ts';
import type { EvalBudgetRequest } from '../../src/eval.ts';

const HASH = 'a'.repeat(64);
const HASH2 = 'b'.repeat(64);

/** 构造全条件满足的 release 请求（只造数据，不放断言）。 */
const releaseRequest = (over: Partial<EvalBudgetRequest> = {}): EvalBudgetRequest => ({
  profile: 'release',
  modelIds: ['model-a', 'model-b'],
  k: 5,
  credentialsApproved: true,
  budgetApproved: true,
  costUsd: 4,
  budgetUsd: 10,
  publicDatasetDigest: HASH,
  heldOutDatasetDigest: HASH2,
  containerDigest: 'c'.repeat(64),
  ...over,
});

test('缺失或损坏的摘要、空白或无效的模型标识全部拒绝', () => {
  for (const patch of [
    { publicDatasetDigest: undefined }, { publicDatasetDigest: 'bad' },
    { modelIds: ['m', ' m '] }, { modelIds: ['m', '  '] }, { modelIds: ['a', 'b', null] },
  ]) {
    assert.equal(EvalBudgetProfilePolicy.evaluate({ ...releaseRequest(), ...patch }).releaseEligible, false);
  }
});

test('release 全条件满足 → 准入且无原因码', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest());
  assert.equal(v.requested, 'release');
  assert.equal(v.granted, 'release');
  assert.equal(v.releaseEligible, true);
  assert.equal(v.modelCount, 2);
  assert.equal(v.k, 5);
  assert.deepEqual(v.reasons, []);
});

test('单模型（含重复 id 去重后 <2）→ 降 smoke 且 SINGLE_MODEL', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ modelIds: ['only', 'only', 'only'] }));
  assert.equal(v.granted, 'smoke');
  assert.equal(v.releaseEligible, false);
  assert.equal(v.modelCount, 1);
  assert.ok(v.reasons.includes('SINGLE_MODEL'));
});

test('k<5 → 降 smoke 且 K_BELOW_FIVE', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ k: 4 }));
  assert.equal(v.granted, 'smoke');
  assert.ok(v.reasons.includes('K_BELOW_FIVE'));
});

test('凭据未获批 → 降 smoke 且 CREDENTIALS_NOT_APPROVED', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ credentialsApproved: false }));
  assert.equal(v.releaseEligible, false);
  assert.ok(v.reasons.includes('CREDENTIALS_NOT_APPROVED'));
});

test('凭据/预算缺省（未显式 true）→ 一律视为未获批', () => {
  const bare: EvalBudgetRequest = {
    profile: 'release', modelIds: ['a', 'b'], k: 5,
    costUsd: 1, budgetUsd: 10,
    publicDatasetDigest: HASH, heldOutDatasetDigest: HASH2, containerDigest: HASH,
  };
  const v = EvalBudgetProfilePolicy.evaluate(bare);
  assert.equal(v.releaseEligible, false);
  assert.ok(v.reasons.includes('CREDENTIALS_NOT_APPROVED'));
  assert.ok(v.reasons.includes('BUDGET_NOT_APPROVED'));
});

test('花费超预算 → COST_BUDGET_EXCEEDED 且降档', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ costUsd: 11, budgetUsd: 10 }));
  assert.equal(v.granted, 'smoke');
  assert.ok(v.reasons.includes('COST_BUDGET_EXCEEDED'));
});

test('held-out 与公开集 digest 相同 → HELD_OUT_INVALID 且降档', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ heldOutDatasetDigest: HASH }));
  assert.equal(v.releaseEligible, false);
  assert.ok(v.reasons.includes('HELD_OUT_INVALID'));
});

test('容器摘要非法 → INVALID_CONTAINER_DIGEST 且降档', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ containerDigest: 'not-a-hash' }));
  assert.equal(v.granted, 'smoke');
  assert.ok(v.reasons.includes('INVALID_CONTAINER_DIGEST'));
});

test('未知 profile → 归一 smoke，永不获得 release 准入', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ profile: 'turbo' as never }));
  assert.equal(v.requested, 'smoke');
  assert.equal(v.granted, 'smoke');
  assert.equal(v.releaseEligible, false);
  assert.ok(v.reasons.includes('UNKNOWN_PROFILE'));
});

test('smoke 档即使数据齐全也永不 releaseEligible', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ profile: 'smoke' }));
  assert.equal(v.requested, 'smoke');
  assert.equal(v.granted, 'smoke');
  assert.equal(v.releaseEligible, false);
  assert.deepEqual(v.reasons, []);
});

test('k 非正整数 → 归一为 1 且 INVALID_K', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({ k: 0 }));
  assert.equal(v.k, 1);
  assert.ok(v.reasons.includes('INVALID_K'));
  assert.ok(v.reasons.includes('K_BELOW_FIVE'));
});

test('null / 非对象 / undefined 脏输入 → fail-closed 到 smoke，不抛裸异常', () => {
  for (const dirty of [null, undefined, 42, 'release', []]) {
    const v = EvalBudgetProfilePolicy.evaluate(dirty);
    assert.equal(v.requested, 'smoke');
    assert.equal(v.granted, 'smoke');
    assert.equal(v.releaseEligible, false);
    assert.ok(v.reasons.includes('INVALID_INPUT'));
  }
});

test('多重缺口叠加 → 逐条列全原因码', () => {
  const v = EvalBudgetProfilePolicy.evaluate(releaseRequest({
    modelIds: ['one'], k: 2, credentialsApproved: false, budgetApproved: false,
    costUsd: 20, budgetUsd: 10, heldOutDatasetDigest: HASH, containerDigest: 'bad',
  }));
  for (const code of ['SINGLE_MODEL', 'K_BELOW_FIVE', 'CREDENTIALS_NOT_APPROVED',
    'BUDGET_NOT_APPROVED', 'COST_BUDGET_EXCEEDED', 'HELD_OUT_INVALID',
    'INVALID_CONTAINER_DIGEST'] as const) {
    assert.ok(v.reasons.includes(code), `缺少原因码 ${code}`);
  }
  assert.equal(v.releaseEligible, false);
});
