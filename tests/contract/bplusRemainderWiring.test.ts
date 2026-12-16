/**
 * 契约测试：B+ 方案剩余内核侧能力经公开子路径可发现、可构造、可执行。
 *
 * 钉死「声明 → 可用」：witness profile 从 /receipts、网络隔离后端从 /sandbox、
 * Durable 三语义与字段归并从 /runtime 导入并实际执行，而不是从内部路径——
 * 否则公开 API 文档写了却没人能按文档拿到。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  WitnessProfilePolicy,
  type WitnessProfileRequest,
} from '../../src/receipts.ts';
import {
  NetworkIsolationBackendResolver,
  type NetworkIsolationProbe,
} from '../../src/sandbox.ts';
import {
  DurableResumeGuard,
  AttributeCoalescer,
  MIGRATING_GEN_AI_KEYS,
  type DurableResumeRequest,
  type CoalescableAttribute,
} from '../../src/runtimePublic.ts';

test('/receipts：默认见证策略档可从公开子路径导入并执行', () => {
  const request: WitnessProfileRequest = {
    candidate: 'witnessed',
    profile: 'strict',
    hasExternalAnchor: false,
    quorumSafe: true,
  };
  const verdict = WitnessProfilePolicy.seal(request);
  assert.equal(verdict.tier, 'anchored');
  assert.equal(verdict.profile, 'strict');
});

test('/sandbox：网络隔离后端解析器可从公开子路径导入并执行', () => {
  const probe: NetworkIsolationProbe = {
    passed: false,
    evidence: '',
    probedAt: new Date().toISOString(),
    basis: 'no evidence',
  };
  const verdict = NetworkIsolationBackendResolver.resolve(
    undefined,
    probe,
    { platform: 'linux', level: 'advisory', basis: 'baseline', osEnforced: false, limitations: [], canaryHint: '' },
    'linux',
  );
  assert.equal(verdict.promoted, false);
  assert.ok(verdict.reasons.includes('NO_BACKEND'));
});

test('/runtime：Durable 三语义守卫可从公开子路径导入并执行', () => {
  const request: DurableResumeRequest = {
    unit: { unitId: 'u-1', completed: true, effectIds: [] },
    effects: [],
    version: { checkpointVersion: 'v1', currentVersion: 'v2', compatible: false },
  };
  const report = DurableResumeGuard.evaluate(request);
  assert.equal(report.canResume, false);
  assert.ok(report.problems.includes('VERSION_INCOMPATIBLE'));
});

test('/runtime：字段归并器可从公开子路径导入并执行（不求和）', () => {
  const attributes: CoalescableAttribute[] = [
    { key: MIGRATING_GEN_AI_KEYS.providerName, value: { stringValue: 'anthropic' } },
    { key: MIGRATING_GEN_AI_KEYS.system, value: { stringValue: 'openai' } },
  ];
  const result = AttributeCoalescer.coalesce(attributes, {
    primary: MIGRATING_GEN_AI_KEYS.providerName,
    legacy: MIGRATING_GEN_AI_KEYS.system,
  });
  assert.equal(result.value, 'anthropic');
  assert.equal(result.conflict, true);
});
