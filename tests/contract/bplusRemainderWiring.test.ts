/**
 * 契约测试：保留的公开子路径导出可直接发现与执行。
 *
 * WitnessProfilePolicy 从 /receipts，NetworkIsolationBackendResolver 从 /sandbox 导入。
 * 已退役的 /runtime 能力不再属于公开契约，其行为由实现单元测试覆盖。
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
