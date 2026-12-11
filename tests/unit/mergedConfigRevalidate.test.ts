/**
 * 合并后配置复验（M53 核心正确性收敛）：跨字段守卫必须在**合并产物**上再跑——
 * user 层 restricted + env 层 elevated=passthrough 正是 2026-11-08 P1 守卫要拒的组合，
 * 逐层验证挡不住。显式 --config 缺失 fail-closed。
 */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { FileConfig } from '../../src/kernel/config/configFile.ts';
import { ConfigError } from '../../src/kernel/config/configError.ts';
import { configFile } from '../../src/kernel/config/configFile.ts';

test('mergeConfigs：跨层组合出单层不可能允许的沙箱配置 ⇒ 合并后复验拒绝', () => {
  // 单层各自合法（restricted 单独出现合法；elevated=passthrough 单独出现也合法）。
  const userLayer = { sandbox: 'restricted' } as Partial<FileConfig>;
  const envLayer = { elevatedSandbox: 'passthrough' } as Partial<FileConfig>;
  assert.throws(
    () => ConfigError.mergeConfigs(userLayer, envLayer),
    (error: unknown) => error instanceof ConfigError,
    'merged artifact must be re-validated (restricted + passthrough is forbidden)',
  );
  // 对照：合法组合合并不受影响。
  const merged = ConfigError.mergeConfigs(
    { sandbox: 'restricted' } as Partial<FileConfig>,
    { elevatedSandbox: 'restricted' } as Partial<FileConfig>,
  );
  assert.equal(merged.sandbox, 'restricted');
});

test('loadLayered：显式 --config 路径不存在 ⇒ 抛错（不再静默跳过）', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cfg-'));
  const missing = join(workspace, 'no-such-config.json');
  assert.throws(
    () => configFile.loadLayered({ workspace, configPath: missing, userHomedir: workspace }),
    (error: unknown) => error instanceof ConfigError && String(error.message).includes(missing),
  );
  // 对照：真实存在的显式配置被读取。
  const real = join(workspace, 'real.json');
  await writeFile(real, JSON.stringify({ maxSteps: 3 }), 'utf8');
  const loaded = configFile.loadLayered({ workspace, configPath: real, userHomedir: workspace });
  assert.equal(loaded.maxSteps, 3);
});
