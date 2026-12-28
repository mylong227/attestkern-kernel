import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'vitest';

import { ErrorCode } from '../../../src/contracts/errors/attestError.ts';
import { ConfigError } from '../../../src/contracts/errors/configError.ts';
import type { AttestConfig } from '../../../src/contracts/ports/config/attestConfig.ts';
import { MemoryStorage } from '../../../src/kernel/adapters/storage/memoryStorage.ts';
import { ConfigSnapshotComposer } from '../../../src/kernel/composition/configSnapshotComposer.ts';
import { ConfigValidation } from '../../../src/kernel/config/configError/configValidation.ts';
import { ConfigFileCodec } from '../../../src/kernel/config/configFileCodec.ts';
import { toolSettingsSlice } from '../../../src/kernel/config/slices/toolSettingsSlice.ts';
import { runtimeConfigInstaller } from '../../../src/kernel/config/runtimeConfigInstaller.ts';

const host = (): AttestConfig => ({
  workspaceRoot: tmpdir(), maxSteps: 1, storage: new MemoryStorage(),
  model: { name: 'tool-settings-test', generate: async () => ({ text: 'ok' }) },
});

test('工具设置只记录显式输入，保留空清单和关闭开关，快照隔离调用方修改', () => {
  const input = host();
  Object.setPrototypeOf(input, { toolCache: { enabled: true }, deferredTools: ['read_file'] });
  const defaults = ConfigSnapshotComposer.compose(input, {});
  assert.deepEqual(defaults.startup.slices?.toolSettings, {});
  assert.equal(toolSettingsSlice.tryParse({ typo: true }), undefined);
  for (const key of ['toolCache', 'decisionEngine', 'media', 'deferredTools']) {
    assert.equal(Object.hasOwn(defaults.legacy, key), false);
  }
  const values = {
    deferredTools: ['web_fetch'], toolCache: { enabled: false, maxEntries: 1 },
    decisionEngine: { mode: 'off' as const, trace: false, warm: false, timeoutMs: 0.5 },
    media: { ffmpegPath: 'custom ffmpeg', extraSearchPaths: ['bin'], videoFormat: 'png' as const },
  };
  const snapshot = ConfigSnapshotComposer.compose({ ...host(), ...values }, {});
  assert.deepEqual(snapshot.startup.slices?.toolSettings, values);
  assert.ok(Object.isFrozen(snapshot.startup.slices?.toolSettings));
  values.deferredTools.push('read_file');
  values.toolCache.enabled = true;
  values.decisionEngine.trace = true;
  values.media.extraSearchPaths.push('other');
  assert.deepEqual(snapshot.legacy.deferredTools, ['web_fetch']);
  assert.equal(snapshot.legacy.toolCache?.enabled, false);
  assert.equal(snapshot.legacy.decisionEngine?.trace, false);
  assert.deepEqual(snapshot.legacy.media?.extraSearchPaths, ['bin']);
  assert.ok(Object.isFrozen(snapshot.legacy.media?.extraSearchPaths));
  assert.deepEqual(ConfigSnapshotComposer.apply({ ...host(), deferredTools: [] }).deferredTools, []);
});

test('直接生成工具快照也拒绝无效值，即使缓存或决策已关闭', () => {
  const invalid: ReadonlyArray<readonly [keyof AttestConfig, unknown]> = [
    ['deferredTools', 'read_file'], ['deferredTools', [false]],
    ['toolCache', { enabled: 'false' }], ['toolCache', { enabled: false, maxEntries: 0 }],
    ['toolCache', { maxEntries: Number.MAX_SAFE_INTEGER + 1 }], ['toolCache', { stale: true }],
    ['decisionEngine', { mode: 'auto' }], ['decisionEngine', { mode: 'off', trace: 0 }],
    ['decisionEngine', { mode: 'off', timeoutMs: 0 }], ['decisionEngine', { mode: 'off', repo: ' ' }],
    ['decisionEngine', { mode: 'off', pythonpath: 'python' }],
    ['media', { maxFrames: '8' }], ['media', { timeoutMs: Infinity }], ['media', { ffprobePath: ' ' }],
    ['media', { extraSearchPaths: ['bin', ''] }], ['media', { videoFormat: 'jpg' }], ['media', { maxFrame: 8 }],
  ];
  for (const [key, value] of invalid) {
    assert.throws(() => ConfigSnapshotComposer.compose({ ...host(), [key]: value }, {}), {
      code: ErrorCode.CONFIG_ERROR, message: new RegExp('config[.]' + key),
    });
    if (key !== 'deferredTools') {
      assert.throws(() => ConfigValidation.validateConfig({ [key]: value }), (error) =>
        error instanceof ConfigError && error.message.includes(key),
      );
    }
  }
});

test('工具文件保持原分组，延迟工具清单只允许 SDK 传入', () => {
  const flat = {
    toolCache: { enabled: true, maxEntries: 8 }, decisionEngine: { mode: 'off' as const }, media: { maxFrames: 5 },
  };
  const grouped = ConfigFileCodec.nest(flat);
  assert.deepEqual(grouped, {
    tools: { toolCache: flat.toolCache }, decision: { decisionEngine: flat.decisionEngine }, media: { media: flat.media },
  });
  const config = ConfigFileCodec.flatten(grouped, 'attestkern.json');
  ConfigValidation.validateConfig(config);
  assert.deepEqual(config, flat);
  assert.throws(() => ConfigValidation.normalizeConfig({ deferredTools: [] }), /deferredTools/);
});

test('文件检查每段只读一次，决策分层允许只覆盖 trace，最终声明仍须指定 mode', () => {
  const reads: string[] = [];
  const file = {};
  for (const key of toolSettingsSlice.fileKeys) {
    assert.ok(ConfigValidation.knownConfigKeys().includes(key));
    Object.defineProperty(file, key, { enumerable: true, get: () => { reads.push(key); return {}; } });
  }
  ConfigValidation.validateConfig(file);
  assert.deepEqual(reads.sort(), [...toolSettingsSlice.fileKeys].sort());
  const partial = ConfigValidation.normalizeConfig({ decisionEngine: { trace: false } });
  const merged = ConfigValidation.mergeConfigs({ decisionEngine: { mode: 'shadow', trace: true } }, partial);
  const snapshot = ConfigSnapshotComposer.compose({ ...host(), decisionEngine: merged.decisionEngine }, {});
  assert.deepEqual(snapshot.legacy.decisionEngine, { mode: 'shadow', trace: false });
  assert.throws(() => ConfigSnapshotComposer.compose({ ...host(), decisionEngine: partial.decisionEngine }, {}), {
    code: ErrorCode.CONFIG_ERROR, message: /config\.decisionEngine\.mode/,
  });
});

test('媒体使用启动环境，显式值优先，超出范围的有限数仍按原上下限处理', () => {
  const env = {
    ATTESTKERN_MEDIA_MAX_FRAMES: '4', ATTESTKERN_MEDIA_MAX_DIMENSION: '640', ATTESTKERN_MEDIA_TIMEOUT_MS: '2000',
  };
  const snapshot = ConfigSnapshotComposer.compose({
    ...host(), media: { maxFrames: 100, sceneThreshold: 0, jpegQuality: 70, maxInputBytes: 1 },
  }, env);
  env.ATTESTKERN_MEDIA_MAX_DIMENSION = '128';
  const options = runtimeConfigInstaller.assemble(snapshot).mediaStack?.options;
  assert.ok(options);
  assert.equal(options.maxFrames, 32);
  assert.equal(options.maxDimension, 640);
  assert.equal(options.timeoutMs, 2000);
  assert.equal(options.sceneThreshold, 0.01);
  assert.equal(options.jpegQuality, 31);
  assert.equal(options.maxInputBytes, 1_048_576);
});
