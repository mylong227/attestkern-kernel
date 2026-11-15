/**
 * 配置段文件面判据（alpha.21）：`toolCache` / `capflow` 从「仅编程入口」补齐到
 * `omniharness.json`——合法值通过、未知键/类型/枚举 fail-closed、缺省零行为。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConfigError } from '../../src/kernel/config/configError.ts';
import type { FileConfig } from '../../src/kernel/config/configFile.ts';

test('alpha.21 toolCache：合法配置通过内核合并校验', () => {
  assert.doesNotThrow(() =>
    ConfigError.mergeConfigs({}, { toolCache: { enabled: true, maxEntries: 8 } } as FileConfig),
  );
  assert.doesNotThrow(() => ConfigError.mergeConfigs({}, { toolCache: {} } as FileConfig));
});

test('alpha.21 toolCache：未知键/非布尔/非正整数一律拒绝', () => {
  assert.throws(
    () => ConfigError.mergeConfigs({}, { toolCache: { stale: 1 } } as unknown as FileConfig),
    ConfigError,
  );
  assert.throws(
    () => ConfigError.mergeConfigs({}, { toolCache: { enabled: 'yes' } } as unknown as FileConfig),
    ConfigError,
  );
  assert.throws(
    () => ConfigError.mergeConfigs({}, { toolCache: { maxEntries: 0 } } as unknown as FileConfig),
    ConfigError,
  );
});

test('alpha.21 capflow：三态模式 + 策略路径合法；未知枚举/空路径拒绝', () => {
  for (const mode of ['off', 'shadow', 'enforce'] as const) {
    assert.doesNotThrow(() =>
      ConfigError.mergeConfigs({}, { capflow: { mode } } as FileConfig),
    );
  }
  assert.doesNotThrow(() =>
    ConfigError.mergeConfigs(
      {},
      { capflow: { mode: 'shadow', policyPath: 'C:/policies/capflow.json' } } as FileConfig,
    ),
  );
  assert.throws(
    () => ConfigError.mergeConfigs({}, { capflow: { mode: 'block' } } as unknown as FileConfig),
    ConfigError,
  );
  assert.throws(
    () => ConfigError.mergeConfigs({}, { capflow: { policyPath: '   ' } } as unknown as FileConfig),
    ConfigError,
  );
});

test('alpha.21：两段缺省时 mergeConfigs 不写入任何键（零行为变更）', () => {
  const merged = ConfigError.mergeConfigs({}, {} as FileConfig) as Record<string, unknown>;
  assert.equal('toolCache' in merged, false);
  assert.equal('capflow' in merged, false);
});
