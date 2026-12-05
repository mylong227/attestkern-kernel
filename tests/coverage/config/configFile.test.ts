/**
 * 域 B 覆盖补测：`ConfigFile`（`config/configFile.ts`）——配置文件加载/写回/分层合并。
 *
 * 分层顺序（低 → 高）：用户级 → 项目级 → profile → bundle 补丁 → 环境变量。
 * 本判据钉住三件事：
 * ① 「文件不存在」是合法空配置，「文件坏了」必须 fail-closed 抛错（不得静默回退 `{}`）；
 * ② 显式 `--config` / `--profile` 是明确意图：路径写错必须启动失败；
 * ③ 信任闸真的作用在项目层/profile 层/bundle 层上（未信任工作区的权威键被剔除）。
 *
 * 隔离：用户级 home 一律注入 `userHomedir`（落在 `omni-cov-b-` 临时根），env 用 `KernelEnv.withSnapshot`。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import type { WorkspaceTrustDecision } from '../../../src/contracts/ports/config/workspaceTrust.ts';
import { ConfigFile } from '../../../src/kernel/config/configFile.ts';
import { ConfigError } from '../../../src/kernel/config/configError.ts';
import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';

/** 每个用例独立的临时根（`omni-cov-b-` 前缀）。 */
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'omni-cov-b-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 写 JSON 文件（自动建父目录）。 */
const writeJson = (file: string, value: unknown): string => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
  return file;
};

/** 临时用户级 home（用户配置落在 `<home>/.omniharness/omniharness.json`）。 */
const homeOf = (): string => join(root, 'home');

/** 断言抛出 `ConfigError` 且消息含 `needle`。 */
const assertConfigError = (run: () => unknown, needle: string): void => {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ConfigError, `应抛 ConfigError，实际 ${String(error)}`);
    assert.ok(
      error.message.includes(needle),
      `错误消息应含「${needle}」，实际：${error.message}`,
    );
    return true;
  });
};

// ---------------------------------------------------------------------------
// find / load / save
// ---------------------------------------------------------------------------

test('ConfigFile.find：从子目录向上找到最近的 omniharness.json', () => {
  const loader = new ConfigFile();
  const workspace = join(root, 'proj');
  const configPath = writeJson(join(workspace, 'omniharness.json'), { model: 'm' });
  const deep = join(workspace, 'a', 'b', 'c');
  mkdirSync(deep, { recursive: true });
  assert.equal(loader.find(deep), configPath);
});

test('ConfigFile.find：整条父链都没有配置文件时返回 undefined', () => {
  const loader = new ConfigFile();
  const isolated = mkdtempSync(join(root, 'isolated-'));
  const found = loader.find(isolated);
  assert.ok(found === undefined || !found.startsWith(root), '不得命中临时根内的文件');
});

test('ConfigFile.load：文件不存在返回空配置（合法空配置语义）', () => {
  assert.deepEqual(new ConfigFile().load(join(root, 'absent.json')), {});
});

test('ConfigFile.load：BOM 容忍、别名为原样、嵌套段被展平', () => {
  const loader = new ConfigFile();
  const file = join(root, 'bom.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `\uFEFF${JSON.stringify({ model: 'm', permission: { defaultDecision: 'ask' } })}`, 'utf8');
  const loaded = loader.load(file) as unknown as Record<string, unknown>;
  assert.equal(loaded['model'], 'm');
  assert.deepEqual(loaded['permission'], { defaultDecision: 'ask' });
});

test('ConfigFile.load：非法 JSON / 顶层非对象 一律 fail-closed（不静默回退空配置）', () => {
  const loader = new ConfigFile();
  const broken = join(root, 'broken.json');
  mkdirSync(dirname(broken), { recursive: true });
  writeFileSync(broken, '{ not json', 'utf8');
  assertConfigError(() => loader.load(broken), '配置文件解析失败');

  const nullTop = join(root, 'null.json');
  writeFileSync(nullTop, 'null', 'utf8');
  assertConfigError(() => loader.load(nullTop), '配置文件解析失败');
});

test('loadLayered：项目配置读不了 / 不是 JSON / 顶层非对象 都是启动失败（readStrict 严格口径）', () => {
  const loader = new ConfigFile();

  const dirAsConfig = join(root, 'ws-dir', 'omniharness.json');
  mkdirSync(dirAsConfig, { recursive: true });
  assertConfigError(
    () => loader.loadLayered({ workspace: join(root, 'ws-dir'), userHomedir: homeOf() }),
    '无法读取配置文件',
  );

  const badJson = join(root, 'ws-json', 'omniharness.json');
  mkdirSync(dirname(badJson), { recursive: true });
  writeFileSync(badJson, '{ not json', 'utf8');
  assertConfigError(
    () => loader.loadLayered({ workspace: join(root, 'ws-json'), userHomedir: homeOf() }),
    '不是合法 JSON',
  );

  const nullTop = join(root, 'ws-null', 'omniharness.json');
  mkdirSync(dirname(nullTop), { recursive: true });
  writeFileSync(nullTop, 'null', 'utf8');
  assertConfigError(
    () => loader.loadLayered({ workspace: join(root, 'ws-null'), userHomedir: homeOf() }),
    '顶层应为对象',
  );
});

test('ConfigFile.save：写出嵌套 JSON 且可被 load 读回；未知键 fail-closed', () => {
  const loader = new ConfigFile();
  const file = join(root, 'nested', 'omniharness.json');
  loader.save(file, {
    model: 'm',
    permission: { defaultDecision: 'ask' },
  } as unknown as Parameters<ConfigFile['save']>[1]);
  assert.equal(existsSync(file), true);
  const readBack = loader.load(file) as unknown as Record<string, unknown>;
  assert.equal(readBack['model'], 'm');
  assert.deepEqual(readBack['permission'], { defaultDecision: 'ask' });

  assertConfigError(
    () =>
      loader.save(file, { nope: 1 } as unknown as Parameters<ConfigFile['save']>[1]),
    '未知配置项',
  );
});

// ---------------------------------------------------------------------------
// loadLayered：层级与信任闸
// ---------------------------------------------------------------------------

test('loadLayered：用户级 → 项目级 → profile → env 的覆盖顺序', () => {
  const loader = new ConfigFile();
  const workspace = join(root, 'ws');
  writeJson(join(homeOf(), '.omniharness', 'omniharness.json'), {
    model: 'user-model',
    reasoning: 'low',
  });
  writeJson(join(workspace, 'omniharness.json'), { reasoning: 'high' });
  writeJson(join(workspace, 'profiles', 'dev.json'), { maxSteps: 9 });

  const merged = KernelEnv.withSnapshot({ OMNIHARNESS_MAX_STEPS: '11' }, () =>
    loader.loadLayered({
      workspace,
      profile: 'dev',
      userHomedir: homeOf(),
    }),
  ) as unknown as Record<string, unknown>;

  assert.equal(merged['model'], 'user-model', '用户级提供底值');
  assert.equal(merged['reasoning'], 'high', '项目级覆盖用户级');
  assert.equal(merged['maxSteps'], 11, '环境变量层最高（压过 profile 的 9）');
});

test('loadLayered：显式 configPath 不存在 ⇒ 启动失败（--config 是明确意图）', () => {
  assertConfigError(
    () =>
      new ConfigFile().loadLayered({
        workspace: join(root, 'ws'),
        configPath: join(root, 'typo.json'),
        userHomedir: homeOf(),
      }),
    '显式指定的配置文件不存在',
  );
});

test('loadLayered：指定不存在的 profile ⇒ 启动失败（不静默忽略）', () => {
  assertConfigError(
    () =>
      new ConfigFile().loadLayered({
        workspace: join(root, 'ws'),
        profile: 'ghost',
        userHomedir: homeOf(),
      }),
    '未找到 profile "ghost"',
  );
});

test('loadLayered：用户级 profile 不受工作区信任约束（只有工作区内 profile 才被过滤）', () => {
  const loader = new ConfigFile();
  const workspace = join(root, 'ws');
  mkdirSync(workspace, { recursive: true });
  writeJson(join(homeOf(), '.omniharness', 'profiles', 'dev.json'), {
    approval: 'ask',
    model: 'user-profile',
  });

  let decision: WorkspaceTrustDecision | undefined;
  const merged = loader.loadLayered({
    workspace,
    profile: 'dev',
    userHomedir: homeOf(),
    trust: { grant: false, onDecision: (value) => (decision = value) },
  }) as unknown as Record<string, unknown>;

  assert.equal(merged['model'], 'user-profile');
  assert.equal(merged['approval'], 'ask', '用户级 profile 是用户自己的选择，不受工作区信任闸剔除');
  assert.equal(decision?.mode, 'restricted');
});

test('loadLayered：未信任工作区的项目层权威键被剔除，并回调信任决策', () => {
  const loader = new ConfigFile();
  const workspace = join(root, 'ws');
  writeJson(join(workspace, 'omniharness.json'), {
    model: 'm',
    approval: 'auto',
    plugin: { enabled: true },
  });

  let decision: WorkspaceTrustDecision | undefined;
  const merged = loader.loadLayered({
    workspace,
    userHomedir: homeOf(),
    trust: { grant: false, onDecision: (value) => (decision = value) },
  }) as unknown as Record<string, unknown>;

  assert.equal(merged['model'], 'm');
  assert.equal('approval' in merged, false, '未信任工作区不得应用 approval');
  assert.equal('plugin' in merged, false, '未信任工作区不得打开插件栈');
  assert.equal(decision?.mode, 'restricted');
  assert.ok((decision?.requested.length ?? 0) >= 2);
});

test('loadLayered：显式信任后项目层权威键生效，但 policy floor 仍被拦住', () => {
  const loader = new ConfigFile();
  const workspace = join(root, 'ws');
  writeJson(join(workspace, 'omniharness.json'), {
    approval: 'auto',
    sandbox: 'restricted',
    mcpServers: [{ name: 'local', command: 'node' }],
  });

  const merged = loader.loadLayered({
    workspace,
    userHomedir: homeOf(),
    trust: { grant: true },
  }) as unknown as Record<string, unknown>;

  assert.equal('approval' in merged, false, 'approval=auto 属 policy floor，信任也不放行');
  assert.equal(merged['sandbox'], 'restricted');
  assert.equal(Array.isArray(merged['mcpServers']), true, '信任后 mcpServers 应生效');
});

test('loadLayered：工作区内 profile 的 extends 父链在信任判定前已合并（父 profile 不得绕过）', () => {
  const loader = new ConfigFile();
  const workspace = join(root, 'ws');
  writeJson(join(workspace, 'profiles', 'base.json'), { approval: 'ask', model: 'base' });
  writeJson(join(workspace, 'profiles', 'dev.json'), { extends: 'base' });

  let decision: WorkspaceTrustDecision | undefined;
  const merged = loader.loadLayered({
    workspace,
    profile: 'dev',
    userHomedir: homeOf(),
    trust: { grant: false, onDecision: (value) => (decision = value) },
  }) as unknown as Record<string, unknown>;

  assert.equal(merged['model'], 'base', '父子 profile 合并结果仍生效');
  assert.equal('approval' in merged, false, '继承来的权威键同样被剔（父 profile 不能绕过信任闸）');
  assert.ok(decision?.requested.some((entry) => entry.source === 'profile'));
});

test('loadLayered：bundle 补丁层叠在 profile 之上、env 之下', () => {
  const loader = new ConfigFile();
  const workspace = join(root, 'ws');
  writeJson(join(workspace, 'profiles', 'dev.json'), { reasoning: 'low', model: 'profile' });
  writeJson(join(workspace, '.omniharness', 'bundle-patches', 'a.json'), {
    patches: [
      { key: 'model', value: 'bundle' },
      { key: 'base_url', value: 'https://gw.internal/v1' },
    ],
  });

  const merged = KernelEnv.withSnapshot({}, () =>
    loader.loadLayered({ workspace, profile: 'dev', userHomedir: homeOf() }),
  ) as unknown as Record<string, unknown>;

  assert.equal(merged['model'], 'bundle', 'bundle 补丁覆盖 profile');
  assert.equal(merged['baseUrl'], 'https://gw.internal/v1', '别名补丁按规范键生效');
  assert.equal(merged['reasoning'], 'low');
});

test('loadLayered：项目配置的 DPAPI 密文无法解密 ⇒ 启动失败并点名「凭据解密失败」', () => {
  const workspace = join(root, 'ws-dpapi');
  writeJson(join(workspace, 'omniharness.json'), { apiKeyDpapi: 'not-a-cipher' });
  if (process.platform !== 'win32') {
    // 非 Windows 没有 DPAPI：密文原样保留（绝不假装解密过）
    const merged = new ConfigFile().loadLayered({ workspace, userHomedir: homeOf() }) as unknown as Record<
      string,
      unknown
    >;
    assert.equal(merged['apiKeyDpapi'], 'not-a-cipher');
    return;
  }
  assertConfigError(
    () => new ConfigFile().loadLayered({ workspace, userHomedir: homeOf() }),
    '凭据解密失败',
  );
});

test('loadLayered：跨层组合出「提权弱于基础」时在合并产物上失败（M53）', () => {
  const loader = new ConfigFile();
  const workspace = join(root, 'ws');
  writeJson(join(homeOf(), '.omniharness', 'omniharness.json'), { sandbox: 'restricted' });
  assertConfigError(
    () =>
      KernelEnv.withSnapshot({ OMNIHARNESS_ELEVATED_SANDBOX: 'passthrough' }, () =>
        loader.loadLayered({ workspace, userHomedir: homeOf() }),
      ),
    '提权后反而更宽松',
  );
});
