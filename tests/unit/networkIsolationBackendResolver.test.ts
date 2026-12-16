import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  NetworkIsolationBackendResolver,
  type NetworkIsolationBackendPort,
  type NetworkIsolationProbe,
} from '../../src/sandbox.ts';
import type { NetworkIsolationCapability } from '../../src/contracts/ports/runtime/sandbox/networkIsolationCapability.ts';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const backend = (over: Partial<NetworkIsolationBackendPort> = {}): NetworkIsolationBackendPort => ({
  backendId: 'wfp',
  platform: 'win32',
  probe: () => probe(),
  ...over,
});
const probe = (over: Partial<NetworkIsolationProbe> = {}): NetworkIsolationProbe => ({
  passed: true,
  evidence: 'connect() EPERM to 1.1.1.1:443',
  error: '',
  probedAt: new Date(NOW).toISOString(),
  basis: 'native socket blocked',
  ...over,
});
const baseline: NetworkIsolationCapability = {
  platform: 'win32',
  level: 'advisory',
  basis: 'mode=blocked proxyPort=0',
  osEnforced: false,
  limitations: ['Windows 原生缺少 OS 级出口强制路由'],
  canaryHint: 'run canary',
};

test('后端 + 通过探测 + 证据 + 新鲜 → 升级 hard-block', () => {
  const v = NetworkIsolationBackendResolver.resolve(backend(), probe(), baseline, 'win32', NOW);
  assert.equal(v.promoted, true);
  assert.equal(v.capability.level, 'hard-block');
  assert.equal(v.capability.osEnforced, true);
  assert.equal(v.capability.canaryHint, '');
  assert.ok(v.capability.basis.includes('wfp'));
  assert.deepEqual(v.reasons, []);
});

test('无后端 → 保留基线、不升级', () => {
  const v = NetworkIsolationBackendResolver.resolve(undefined, probe(), baseline, 'win32', NOW);
  assert.equal(v.promoted, false);
  assert.equal(v.capability.level, 'advisory');
  assert.ok(v.reasons.includes('NO_BACKEND'));
});

test('平台不符 → 不升级', () => {
  const v = NetworkIsolationBackendResolver.resolve(backend(), probe(), baseline, 'linux', NOW);
  assert.equal(v.promoted, false);
  assert.ok(v.reasons.includes('PLATFORM_MISMATCH'));
});

test('非法 backendId → 不升级', () => {
  const v = NetworkIsolationBackendResolver.resolve(backend({ backendId: '  ' }), probe(), baseline, 'win32', NOW);
  assert.equal(v.promoted, false);
  assert.ok(v.reasons.includes('INVALID_BACKEND_ID'));
});

test('探测未通过 → 不升级', () => {
  const v = NetworkIsolationBackendResolver.resolve(backend(), probe({ passed: false }), baseline, 'win32', NOW);
  assert.equal(v.promoted, false);
  assert.ok(v.reasons.includes('PROBE_NOT_PASSED'));
});

test('探测异常（error 非空）→ 不升级，即使 passed=true', () => {
  const v = NetworkIsolationBackendResolver.resolve(backend(), probe({ error: 'spawn ENOENT' }), baseline, 'win32', NOW);
  assert.equal(v.promoted, false);
  assert.ok(v.reasons.includes('PROBE_ERROR'));
});

test('无证据 / 无依据 → 不升级', () => {
  const noEv = NetworkIsolationBackendResolver.resolve(backend(), probe({ evidence: '  ' }), baseline, 'win32', NOW);
  assert.ok(noEv.reasons.includes('NO_EVIDENCE'));
  const noBasis = NetworkIsolationBackendResolver.resolve(backend(), probe({ basis: '' }), baseline, 'win32', NOW);
  assert.ok(noBasis.reasons.includes('NO_BASIS'));
  assert.equal(noBasis.promoted, false);
});

test('无 probe / null probe / 非法时间 → 不升级', () => {
  const none = NetworkIsolationBackendResolver.resolve(backend(), undefined, baseline, 'win32', NOW);
  assert.ok(none.reasons.includes('NO_PROBE'));
  const nullProbe = NetworkIsolationBackendResolver.resolve(backend(), null as never, baseline, 'win32', NOW);
  assert.deepEqual(nullProbe.reasons, ['NO_PROBE']);
  assert.equal(nullProbe.promoted, false);
  assert.deepEqual(nullProbe.capability, baseline);
  const bad = NetworkIsolationBackendResolver.resolve(backend(), probe({ probedAt: 'not-a-date' }), baseline, 'win32', NOW);
  assert.ok(bad.reasons.includes('INVALID_TIMESTAMP'));
});

test('过期 / 未来时间 → 不升级（证据新鲜度）', () => {
  const stale = NetworkIsolationBackendResolver.resolve(
    backend(),
    probe({ probedAt: new Date(NOW - 6 * 60 * 1000).toISOString() }),
    baseline,
    'win32',
    NOW,
  );
  assert.ok(stale.reasons.includes('STALE_PROBE'));
  const future = NetworkIsolationBackendResolver.resolve(
    backend(),
    probe({ probedAt: new Date(NOW + 1000).toISOString() }),
    baseline,
    'win32',
    NOW,
  );
  assert.ok(future.reasons.includes('STALE_PROBE'));
});
