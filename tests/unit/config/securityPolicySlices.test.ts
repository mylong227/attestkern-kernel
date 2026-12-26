import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ErrorCode } from '../../../src/contracts/errors/attestError.ts';
import type { AttestConfig } from '../../../src/contracts/ports/config/attestConfig.ts';
import { MemoryStorage } from '../../../src/kernel/adapters/storage/memoryStorage.ts';
import { ConfigSnapshotComposer } from '../../../src/kernel/composition/configSnapshotComposer.ts';
import { accessPolicySlice } from '../../../src/kernel/config/slices/accessPolicySlice.ts';
import { toolSafetySlice } from '../../../src/kernel/config/slices/toolSafetySlice.ts';
import { ConfigValidation } from '../../../src/kernel/config/configError/configValidation.ts';

const host = (): AttestConfig => ({
  workspaceRoot: '/tmp', maxSteps: 0, storage: new MemoryStorage(),
  model: { name: 'safety-test', generate: async () => ({ text: 'ok' }) },
});

test('直接装配与 SDK 同样拒绝非法安全配置，错误包含配置路径', () => {
  const cases: ReadonlyArray<readonly [keyof AttestConfig, unknown]> = [
    ['ctaMode', 'disable'], ['promptInjectionGuard', 'true'], ['promptInjectionGuardWeakPolicy', 'allow'],
    ['promptInjectionGuardThresholds', { file: 0 }], ['promptInjectionGuardThresholds', { weak: 1 }],
    ['selfVerify', { enabled: false, timeotMs: 1 }], ['selfVerify', { enabled: true, timeoutMs: -1 }],
    ['permission', { rules: [{ decision: 'allow' }] }], ['rbac', { enabled: true }],
    ['calibratedAutonomy', { alpha: { readOnly: 1 } }], ['capflow', { policyPath: ' ' }],
    ['ssrfPolicy', { metadataHosts: ['bad host'] }],
    ['ssrfPolicy', { networkEgress: { allowedHosts: [], mode: 'proxy' } }],
    ['ssrfPolicy', { networkEgress: { allowedHosts: [], policy: {} } }],
    ['ssrfPolicy', { networkEgress: { allowedHosts: [], allowedPorts: [1, 65536] } }],
    ['ssrfPolicy', { ipv4Blocks: [['10.0.0.0', 33]] }],
  ];
  for (const [key, value] of cases) {
    assert.throws(() => ConfigSnapshotComposer.compose({ ...host(), [key]: value }, {}),
      { code: ErrorCode.CONFIG_ERROR, message: new RegExp('config\\.' + key) }, key);
  }
});

test('文件中权限裁决只接受枚举字符串，不能把数组隐式转换为 allow', () => {
  for (const permission of [{ defaultDecision: ['allow'] }, { rules: [{ toolName: 'read', decision: ['allow'] }] }]) {
    assert.throws(() => ConfigValidation.validateConfig(ConfigValidation.normalizeConfig({ permission })),
      { code: ErrorCode.CONFIG_ERROR, message: /permission/ });
  }
});

test('安全切片不补写缺省值，顶层只读取显式配置，文件白名单不接收 SDK 专用键', () => {
  const input = host();
  Object.setPrototypeOf(input, { ctaMode: 'enforce', permission: { defaultDecision: 'allow' } });
  const snapshot = ConfigSnapshotComposer.compose(input, {});
  for (const slice of [accessPolicySlice, toolSafetySlice]) {
    assert.deepEqual(snapshot.startup.slices?.[slice.id], {});
    assert.equal(slice.tryParse({ typo: true }), undefined);
    for (const key of Object.keys(slice.schema.shape)) {
      assert.equal(Object.hasOwn(snapshot.legacy, key), false);
    }
  }
  for (const key of Object.keys(toolSafetySlice.schema.shape)) {
    assert.throws(() => ConfigValidation.normalizeConfig({ [key]: true }), /未知配置项/);
  }
  assert.deepEqual([...accessPolicySlice.fileKeys].sort(), Object.keys(accessPolicySlice.schema.shape).sort());
});

test('显式关闭和零值保持原意，修改宿主的嵌套对象不影响已生成的安全快照', () => {
  const permission = { rules: [{ toolName: 'read', decision: 'ask' as const }] };
  const rbac = { enabled: true, role: 'dev', roles: { dev: { allow: ['read'], deny: ['write'] } } };
  const alpha = { stateMutating: 0.2 };
  const thresholds = { memory: 2, unknown: 1 };
  const verify = { enabled: false, timeoutMs: 0, cooldownMs: 0, maxDigestLines: 0 };
  const access = {
    permission, rbac, calibratedAutonomy: { alpha }, capflow: { mode: 'off' as const },
    ssrfPolicy: { metadataHosts: [], internalSuffixes: ['.corp'], ipv4Blocks: [['10.0.0.0', 8] as const] },
  };
  const tools = {
    ctaMode: 'off' as const, promptInjectionGuard: false, promptInjectionGuardWeakPolicy: 'observe' as const,
    promptInjectionGuardThresholds: thresholds, selfVerify: verify,
  };
  const snapshot = ConfigSnapshotComposer.compose({ ...host(), ...tools, ...access }, {});
  assert.deepEqual(snapshot.startup.slices?.accessPolicy, access);
  assert.deepEqual(snapshot.startup.slices?.toolSafety, tools);
  const before = structuredClone({ ...access, ...tools });
  permission.rules[0]!.toolName = 'write';
  rbac.roles.dev.allow.push('*');
  thresholds.memory = 3;
  alpha.stateMutating = 0.9;
  verify.enabled = true;
  access.ssrfPolicy.internalSuffixes.push('.other');
  for (const [key, value] of Object.entries(before)) assert.deepEqual(Reflect.get(snapshot.legacy, key), value);
  assert.ok(Object.isFrozen(snapshot.legacy.permission?.rules?.[0]));
  assert.ok(Object.isFrozen(snapshot.legacy.rbac?.roles?.['dev']?.allow));
  assert.ok(Object.isFrozen(snapshot.legacy.promptInjectionGuardThresholds));
  assert.ok(Object.isFrozen(snapshot.legacy.calibratedAutonomy?.alpha));
});

test('文件入口对五个安全段各读取一次，出站回调和已解析策略仅允许 SDK 注入', () => {
  const seen: string[] = [];
  const cfg = {};
  for (const key of accessPolicySlice.fileKeys) {
    Object.defineProperty(cfg, key, { enumerable: true, get: () => { seen.push(key); return {}; } });
  }
  ConfigValidation.validateConfig(cfg);
  assert.deepEqual(seen.sort(), [...accessPolicySlice.fileKeys].sort());
  const lookup = async () => ['192.0.2.1'];
  const onEgress = () => undefined;
  const policy = { metadataHosts: [], internalSuffixes: [], ipv4Blocks: [] };
  const egress = { allowedHosts: ['service.test'], lookup, onEgress, policy };
  const result = ConfigSnapshotComposer.compose({ ...host(), ssrfPolicy: { networkEgress: egress } }, {});
  assert.equal(result.legacy.ssrfPolicy?.networkEgress?.lookup, lookup);
  assert.equal(result.legacy.ssrfPolicy?.networkEgress?.onEgress, onEgress);
  assert.deepEqual(result.legacy.ssrfPolicy?.networkEgress?.policy, policy);
  for (const field of [{ lookup }, { onEgress }, { policy }]) {
    const networkEgress = { allowedHosts: [], ...field };
    assert.throws(() => ConfigValidation.validateConfig({ ssrfPolicy: { networkEgress } }), /networkEgress/);
  }
});

test('无效代理凭据不会出现在错误消息里，出站超时遵守原网络守卫边界', () => {
  const token = 'invalid-secret-not-for-diagnostics';
  for (const overrides of [{ proxyToken: token }, { idleTimeoutMs: -1 }, { idleTimeoutMs: 2_147_483_648 }]) {
    const networkEgress = { allowedHosts: [], ...overrides };
    const invalid = { ssrfPolicy: { networkEgress } };
    for (const call of [
      () => ConfigValidation.validateConfig(invalid),
      () => ConfigSnapshotComposer.compose({ ...host(), ...invalid }, {}),
    ]) {
      assert.throws(call, (error: Error) => error.message.includes('networkEgress') && !error.message.includes(token));
    }
  }
  for (const idleTimeoutMs of [0, 2_147_483_647]) {
    const networkEgress = { allowedHosts: [], idleTimeoutMs };
    assert.doesNotThrow(() => ConfigValidation.validateConfig({ ssrfPolicy: { networkEgress } }));
  }
});
