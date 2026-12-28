import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ErrorCode } from '../../../src/contracts/errors/attestError.ts';
import { ConfigError } from '../../../src/contracts/errors/configError.ts';
import type { IsolationLevel } from '../../../src/contracts/ports/capability/isolationLevel.ts';
import type { TrustTier } from '../../../src/contracts/ports/capability/trustTier.ts';
import type { AttestConfig } from '../../../src/contracts/ports/config/attestConfig.ts';
import { MemoryStorage } from '../../../src/kernel/adapters/storage/memoryStorage.ts';
import { ConfigSnapshotComposer } from '../../../src/kernel/composition/configSnapshotComposer.ts';
import { extensionSettingsSlice } from '../../../src/kernel/config/slices/extensionSettingsSlice.ts';
import { ConfigFileCodec } from '../../../src/kernel/config/configFileCodec.ts';
import { ConfigValidation } from '../../../src/kernel/config/configError/configValidation.ts';

const host = (): AttestConfig => ({
  workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
  model: { name: 'extensions-test', generate: async () => ({ text: 'ok' }) },
});

test('扩展配置缺省不补写，也不从宿主原型继承启用开关', () => {
  const input = host();
  Object.setPrototypeOf(input, {
    plugin: { enabled: true }, evolutionRlvr: { enabled: true, autoRun: true }, capability: { enabled: true },
  });
  const { legacy, startup } = ConfigSnapshotComposer.compose(input, {});
  assert.deepEqual(startup.slices?.extensionSettings, {});
  assert.equal(extensionSettingsSlice.tryParse({ typo: true }), undefined);
  assert.deepEqual([...extensionSettingsSlice.fileKeys].sort(), Object.keys(extensionSettingsSlice.schema.shape).sort());
  for (const key of ['plugin', 'evolutionRlvr', 'capability']) assert.equal(Object.hasOwn(legacy, key), false);
});

test('扩展配置保留关闭、空列表和零阈值，启动后修改嵌套输入不影响快照', () => {
  const plugin = { enabled: false, dir: 'workspace plugins', permissions: ['fs.read'], only: ['local'] };
  const evolutionRlvr = {
    enabled: true, autoRun: false, kernel: false, maxCandidates: 1, samplesPerPrompt: 1,
    minReward: 0, minGain: 0, archiveMaxPerBucket: 1, verifyCommand: '  check  ', verifyCodeFileExtension: '.ts', ledgerDir: 'ledger',
  };
  const isolationDefaults: { trustTier: TrustTier; isolation: IsolationLevel } = {
    trustTier: 'external', isolation: 'os-sandbox',
  };
  const capability = { enabled: true, sources: ['local'], isolationDefaults };
  const sections = { plugin, evolutionRlvr, capability };
  ConfigValidation.validateConfig(sections);
  const { legacy, startup } = ConfigSnapshotComposer.compose({ ...host(), ...sections }, {});
  const snapshot = startup.slices?.extensionSettings;
  assert.deepEqual(snapshot, sections);
  assert.ok(Object.isFrozen(snapshot));
  plugin.permissions.push('fs.write');
  plugin.only.length = 0;
  evolutionRlvr.autoRun = true;
  capability.sources.push('other');
  isolationDefaults.trustTier = 'core';
  isolationDefaults.isolation = 'vm';
  assert.deepEqual(legacy.plugin?.permissions, ['fs.read']);
  assert.deepEqual(legacy.plugin?.only, ['local']);
  assert.equal(legacy.evolutionRlvr?.autoRun, false);
  assert.equal(legacy.evolutionRlvr?.verifyCommand, '  check  ');
  assert.deepEqual(legacy.capability?.sources, ['local']);
  assert.deepEqual(legacy.capability?.isolationDefaults, { trustTier: 'external', isolation: 'os-sandbox' });
  assert.deepEqual(snapshot, { plugin: legacy.plugin, evolutionRlvr: legacy.evolutionRlvr, capability: legacy.capability });
  assert.ok(Object.isFrozen(legacy.plugin?.permissions));
  assert.ok(Object.isFrozen(legacy.capability?.isolationDefaults));
  const other = ConfigSnapshotComposer.compose({ ...host(), plugin: { permissions: [], only: [] } }, {});
  assert.deepEqual(other.legacy.plugin, { permissions: [], only: [] });
});

test('文件保留 plugins 和 evolution 分组，嵌套和扁平配置得到相同的启动值', () => {
  const flat = {
    plugin: { enabled: true, permissions: ['fs.read'] },
    capability: { enabled: false }, evolutionRlvr: { enabled: true, autoRun: false, minGain: 0 },
  };
  const grouped = ConfigFileCodec.nest(flat);
  assert.deepEqual(grouped, {
    plugins: { plugin: flat.plugin, capability: flat.capability }, evolution: { evolutionRlvr: flat.evolutionRlvr },
  });
  for (const file of [grouped, flat]) {
    const config = ConfigFileCodec.flatten(file, 'attestkern.json');
    ConfigValidation.validateConfig(config);
    const { plugin, capability, evolutionRlvr } = config;
    const { startup } = ConfigSnapshotComposer.compose({ ...host(), plugin, capability, evolutionRlvr }, {});
    assert.deepEqual(startup.slices?.extensionSettings, flat);
  }
});

test('每个扩展配置段在文件校验中只读取一次', () => {
  const reads: string[] = [];
  const file = {};
  for (const key of extensionSettingsSlice.fileKeys) {
    Object.defineProperty(file, key, { enumerable: true, get: () => { reads.push(key); return {}; } });
  }
  ConfigValidation.validateConfig(file);
  assert.deepEqual(reads.sort(), [...extensionSettingsSlice.fileKeys].sort());
});

test('快照和文件即使在功能关闭时也拒绝非法权限、演化预算、能力隔离和未知键', () => {
  const invalid: ReadonlyArray<readonly [keyof Pick<AttestConfig, 'plugin' | 'evolutionRlvr' | 'capability'>, unknown]> = [
    ['plugin', { enabled: false, permissions: ['fs.read', 'fs.everything'] }],
    ['plugin', { permissions: [['fs.read']] }], ['plugin', { only: [' '] }], ['plugin', { dir: '' }],
    ['plugin', { enabld: true }], ['plugin', { enabled: 1 }],
    ['evolutionRlvr', { enabled: false, samplesPerPrompt: 0 }], ['evolutionRlvr', { maxCandidates: 0.5 }],
    ['evolutionRlvr', { archiveMaxPerBucket: Number.MAX_SAFE_INTEGER + 1 }],
    ['evolutionRlvr', { minReward: Number.NaN }], ['evolutionRlvr', { minGain: -1 }],
    ['evolutionRlvr', { autoRun: 'true' }], ['evolutionRlvr', { verifyCommand: ' ' }],
    ['evolutionRlvr', { ledgerDir: '' }], ['evolutionRlvr', { verifyCodeFileExtension: 1 }],
    ['evolutionRlvr', { autoRum: true }],
    ['capability', { enabled: false, isolationDefaults: { isolation: 'unknown' } }],
    ['capability', { isolationDefaults: { trustTier: ['core'] } }], ['capability', { sources: [false] }],
    ['capability', { isolationDefaults: { trusTier: 'core' } }], ['capability', { isolationDefault: {} }],
  ];
  for (const [key, value] of invalid) {
    assert.throws(() => ConfigSnapshotComposer.compose({ ...host(), [key]: value }, {}), {
      code: ErrorCode.CONFIG_ERROR, message: new RegExp('config[.]' + key),
    });
    assert.throws(() => ConfigValidation.validateConfig({ [key]: value }), (error) =>
      error instanceof ConfigError && error.message.includes(key),
    );
  }
});
