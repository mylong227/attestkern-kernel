/**
 * 配置分层与 env 归一的边界判据（2026-11-11 审计 P2 闭环）。
 *
 * 三条：
 *  1. **profile 的用户级查找跟随注入 home**：否则隔离实例（测试/宿主指定 userHomedir）
 *     会被真实 `~/.attestkern` 的机器级 profile 静默污染；
 *  2. **bundle 补丁只接受规范键**：旧键别名已移除，规范键补丁生效，旧键按未知键 fail-closed 跳过；
 *  3. **空白数值 env 不是 0**：`ATTESTKERN_MAX_STEPS=" "` 曾走 `Number(' ') === 0`，而
 *     `maxSteps=0` 的语义是「不限步数」——引号写歪就把步数上限关掉（env 是最高层）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { ConfigError } from '../../src/kernel/config/configError.ts';
import { ProfileLoader } from '../../src/kernel/config/profileLoader.ts';
import { AttestHome } from '../../src/kernel/util/attestHome.ts';

const dirs: string[] = [];

/** 造一个临时目录（afterEach 清理）。 */
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-config-layer-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ProfileLoader：用户级 profile 只读注入的 home（不再回落到真实 ~/.attestkern）', () => {
  const projectDir = tempDir();
  const homeA = tempDir();
  const homeB = tempDir();
  const userHomeA = AttestHome.dir(homeA);
  mkdirSync(join(userHomeA, 'profiles'), { recursive: true });
  writeFileSync(join(userHomeA, 'profiles', 'dev.json'), '{"maxSteps": 7}\n', 'utf8');

  const loader = new ProfileLoader();
  assert.equal(
    loader.find(projectDir, 'dev', homeA),
    join(userHomeA, 'profiles', 'dev.json'),
    '注入 home 里的 profile 必须命中',
  );
  assert.equal(
    loader.find(projectDir, 'dev', homeB),
    undefined,
    '另一个（隔离）home 里没有该 profile ⇒ 必须找不到（不得回落到真实用户目录）',
  );
});

test('bundle 补丁：规范键生效，旧别名键不再被接受', () => {
  const workspace = tempDir();
  const patches = join(workspace, '.attestkern', 'bundle-patches');
  mkdirSync(patches, { recursive: true });
  writeFileSync(
    join(patches, 'x.json'),
    JSON.stringify({ patches: [
      { key: 'baseUrl', value: 'https://gw.internal/v1' },
      { key: 'base_url', value: 'https://old.internal/v1' },
    ] }),
    'utf8',
  );
  const layer = ConfigError.loadBundlePatchLayer(workspace) as Record<string, unknown>;
  assert.equal(
    layer['baseUrl'],
    'https://gw.internal/v1',
    `别名键必须落成规范键（实际：${JSON.stringify(layer)}）`,
  );
  assert.equal('base_url' in layer, false, '旧别名不得进入配置层');
});

test('env 数值项：空白按未设置处理；非法十进制字面量 fail-closed', () => {
  const saved = process.env['ATTESTKERN_MAX_STEPS'];
  try {
    process.env['ATTESTKERN_MAX_STEPS'] = '   ';
    assert.deepEqual(ConfigError.readEnvConfig(), {}, '空白 env 不是 0（0 = 不限步数，等于关掉上限）');

    process.env['ATTESTKERN_MAX_STEPS'] = '0x20';
    assert.throws(
      () => ConfigError.readEnvConfig(),
      /ATTESTKERN_MAX_STEPS/u,
      '十六进制/Infinity 之类不是十进制字面量，必须启动即报错',
    );

    process.env['ATTESTKERN_MAX_STEPS'] = ' 12 ';
    assert.deepEqual(ConfigError.readEnvConfig(), { maxSteps: 12 }, '两侧空白应被 trim 后正常解析');
  } finally {
    if (saved === undefined) delete process.env['ATTESTKERN_MAX_STEPS'];
    else process.env['ATTESTKERN_MAX_STEPS'] = saved;
  }
});
