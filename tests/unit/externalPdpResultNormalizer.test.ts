import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ExternalPdpResultNormalizer } from '../../src/kernel/adapters/policy/externalPdpResultNormalizer.ts';
import { AuthZenFloorPolicy } from '../../src/kernel/adapters/policy/authZenFloorPolicy.ts';

test('OPA 归一：allow→permit、deny→deny、undefined/未定义→deny+not-applicable', () => {
  assert.deepEqual(ExternalPdpResultNormalizer.normalize({ engine: 'opa', allow: true, defined: true }), {
    engine: 'opa', decision: 'permit', status: 'matched', skipOnErrorRisk: false, reasons: ['OPA_ALLOW'],
  });
  assert.equal(ExternalPdpResultNormalizer.normalize({ engine: 'opa', allow: false, defined: true }).decision, 'deny');
  const undefinedResult = ExternalPdpResultNormalizer.normalize({ engine: 'opa', allow: undefined, defined: false });
  assert.equal(undefinedResult.decision, 'deny');
  assert.equal(undefinedResult.status, 'not-applicable');
  assert.equal(ExternalPdpResultNormalizer.normalize({ engine: 'opa', allow: true, defined: false }).decision, 'deny');
});

test('Cedar skip-on-error：hadError 或属性缺失即 deny+error，绝不把异常当 allow', () => {
  const skipped = ExternalPdpResultNormalizer.normalize({ engine: 'cedar', effect: 'allow', hadError: true });
  assert.equal(skipped.decision, 'deny');
  assert.equal(skipped.status, 'error');
  assert.equal(skipped.skipOnErrorRisk, true);
  assert.ok(skipped.reasons.includes('CEDAR_SKIP_ON_ERROR'));
  assert.equal(ExternalPdpResultNormalizer.normalize({ engine: 'cedar', effect: undefined, hadError: false }).decision, 'deny');
  assert.equal(ExternalPdpResultNormalizer.normalize({ engine: 'cedar', effect: 'allow', hadError: false }).decision, 'permit');
  assert.equal(ExternalPdpResultNormalizer.normalize({ engine: 'cedar', effect: 'deny', hadError: false }).decision, 'deny');
});

test('形状非法与外部引擎未知一律 deny+error，不抛裸异常', () => {
  for (const bad of [null, undefined, 42, 'allow', { engine: 'unknown' }, { engine: 'opa', allow: true, defined: true, hadError: true }]) {
    const result = ExternalPdpResultNormalizer.normalize(bad);
    assert.equal(result.decision, 'deny');
    assert.equal(result.status, 'error');
  }
});

test('floor 不可放宽：外部 permit 归一结果遇 floor deny 仍 deny（组合器分歧可解释）', async () => {
  const floor = {
    decision: 'deny' as const, status: 'matched' as const, reasons: ['floor: private network'],
    policyVersion: 'floor-1', policyHash: 'a'.repeat(64),
  };
  const normalized = ExternalPdpResultNormalizer.normalize({ engine: 'opa', allow: true, defined: true });
  assert.equal(normalized.decision, 'permit');
  const external = {
    decision: normalized.decision, status: normalized.status, reasons: normalized.reasons,
    policyVersion: 'opa-3', policyHash: 'a'.repeat(64),
  };
  const request = {
    subject: { id: 'user-1', roles: [], tenant: 'acme' },
    action: { name: 'tool:invoke', attributes: {} },
    resource: { type: 'tool', id: 'shell' },
    context: { requestId: 'req-1', timestamp: '2026-12-16T10:00:00Z' },
  };
  const verdict = await new AuthZenFloorPolicy(
    { evaluate: () => floor },
    { evaluate: () => external },
    { expectedPolicyHash: 'a'.repeat(64) },
  ).decide(request);
  assert.equal(verdict.effective, 'deny', '外部 permit 不得放宽 floor deny');
  assert.equal(verdict.divergence, true, '分歧必须可解释');
  assert.ok(verdict.reasons.some((reason) => reason.includes('floor')));
});
