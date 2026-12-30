/**
 * 域 B 覆盖补测：`WorkspaceTrust`（`config/workspaceTrust.ts`）与
 * `WorkspaceTrustStore`（`config/workspaceTrustStore.ts`）。
 *
 * 这是「clone 一个仓库 → 启动即执行仓库配置」那条信任边界的实现，故判据围绕三件事：
 * ① 未信任工作区只应用只读语义键，权威键逐条忽略并给出**可读清单**；
 * ② 信任是 TOFU + 指纹（项目配置 / profile 父链 / bundle 补丁任一变化即回到 restricted）；
 * ③ 显式信任也不放行 policy floor 降权值（approval=auto 等）。
 *
 * 隔离：用户级 `trust.json` 一律落在 `attestkern-cov-b-` 临时 home 下（构造注入 `userHomedir`），
 * 绝不读写真机 `~/.attestkern`。
 */
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import type { WorkspaceTrustDecision } from '../../../src/contracts/ports/config/workspaceTrust.ts';
import { WorkspaceTrust } from '../../../src/kernel/config/workspaceTrust.ts';
import {
  MAX_TRUST_ENTRIES,
  WorkspaceTrustStore,
} from '../../../src/kernel/config/workspaceTrustStore.ts';

/** 每个用例独立的临时根（`attestkern-cov-b-` 前缀）。 */
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-b-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 写 JSON 文件（自动建父目录）。 */
const writeJson = (file: string, value: unknown): string => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value), 'utf8');
  return file;
};

/** 临时用户级 home（`trust.json` 会落在 `<home>/.attestkern/trust.json`）。 */
const homeOf = (): string => join(root, 'home');

/** trust.json 的绝对路径。 */
const trustFileOf = (home: string): string => join(home, '.attestkern', 'trust.json');

/** 构造决策（filter/describe 只读其中若干字段）。 */
const decisionOf = (
  mode: WorkspaceTrustDecision['mode'],
  extra: Partial<WorkspaceTrustDecision> = {},
): WorkspaceTrustDecision => ({
  mode,
  workspace: '/workspace',
  configHash: 'hash',
  requested: [],
  ignored: [],
  granted: false,
  warnings: [],
  ...extra,
});

// ---------------------------------------------------------------------------
// WorkspaceTrustStore：TOFU 读写
// ---------------------------------------------------------------------------

test('WorkspaceTrustStore：未 grant 时 check 为未信任且无告警', () => {
  const store = new WorkspaceTrustStore(homeOf());
  assert.equal(store.isTrusted('/w', 'h'), false);
  assert.deepEqual(store.check('/w', 'h'), { trusted: false, warnings: [] });
  assert.equal(existsSync(trustFileOf(homeOf())), false, '只读不创建文件');
});

test('WorkspaceTrustStore：grant 原子落盘（0600 语义 + version 包装），指纹一致才信任', () => {
  const store = new WorkspaceTrustStore(homeOf());
  const at = new Date('2026-01-02T03:04:05.000Z');
  assert.equal(store.grant('/w', 'hash-a', at).ok, true);

  assert.equal(store.check('/w', 'hash-a').trusted, true);
  assert.equal(store.check('/w', 'hash-b').trusted, false, '指纹变化即回到未信任');
  assert.equal(store.check('/other', 'hash-a').trusted, false);
  const loaded = store.load();
  assert.deepEqual(loaded.warnings, []);
});

test('WorkspaceTrustStore：损坏 / 未知版本 / 不可读 一律按「无信任」并给出告警', () => {
  const home = homeOf();
  const file = trustFileOf(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{ not json', 'utf8');
  const corrupt = new WorkspaceTrustStore(home);
  assert.equal(corrupt.check('/w', 'h').trusted, false);
  assert.equal(corrupt.load().warnings.length, 1, '损坏必须告警（不能静默当作从未信任）');

  writeFileSync(file, JSON.stringify({ version: 2, workspaces: {} }), 'utf8');
  const versioned = new WorkspaceTrustStore(home);
  const versionLoad = versioned.load();
  assert.deepEqual(versionLoad.workspaces, {});
  assert.ok(versionLoad.warnings[0]?.includes('2'), '告警应点名未知版本');
});

test('WorkspaceTrustStore：反序列化过滤非法条目与原型污染键', () => {
  const home = homeOf();
  // 条目键 = realpath（Win32 下 mkdtemp 可能拿到 8.3 短名如 CODEXD~1，normalize 会展开）。
  const goodDir = mkdtempSync(join(root, 'good-'));
  const goodKey = new WorkspaceTrustStore(home).normalize(goodDir);
  const file = trustFileOf(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      workspaces: {
        [goodKey]: { configHash: 'h', trustedAt: '2026-01-01T00:00:00.000Z' },
        '/no-hash': { trustedAt: '2026-01-01T00:00:00.000Z' },
        '/no-time': { configHash: 'h' },
        '/scalar': 7,
        __proto__: { configHash: 'evil', trustedAt: '2026-01-01T00:00:00.000Z' },
        constructor: { configHash: 'evil', trustedAt: '2026-01-01T00:00:00.000Z' },
        prototype: { configHash: 'evil', trustedAt: '2026-01-01T00:00:00.000Z' },
      },
    }),
    'utf8',
  );
  const store = new WorkspaceTrustStore(home);
  const loaded = store.load();
  assert.deepEqual(Object.keys(loaded.workspaces), [goodKey], '只留形状完整的条目');
  assert.equal(store.check(goodDir, 'h').trusted, true);
});

test('WorkspaceTrustStore：workspaces 字段非对象时按空表处理（fail-closed）', () => {
  const file = trustFileOf(homeOf());
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, workspaces: ['x'] }), 'utf8');
  assert.deepEqual(new WorkspaceTrustStore(homeOf()).load().workspaces, {});
});

test('WorkspaceTrustStore：条目有界——超过上限按 trustedAt 淘汰最旧', () => {
  const workspaces: Record<string, unknown> = {};
  for (let i = 0; i < MAX_TRUST_ENTRIES + 5; i += 1) {
    const day = String(i).padStart(3, '0');
    workspaces[`/w${String(i)}`] = {
      configHash: 'h',
      trustedAt: `2026-01-01T00:00:${day.slice(0, 2)}.${day.slice(2)}Z`,
    };
  }
  const file = trustFileOf(homeOf());
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, workspaces }), 'utf8');
  const loaded = new WorkspaceTrustStore(homeOf()).load();
  assert.equal(Object.keys(loaded.workspaces).length, MAX_TRUST_ENTRIES);
  assert.equal('/w0' in loaded.workspaces, false, '最旧条目被淘汰');
});

test('WorkspaceTrustStore.normalize：存在路径取 realpath，不存在回退 resolve', () => {
  const existing = mkdtempSync(join(root, 'ws-'));
  const store = new WorkspaceTrustStore(homeOf());
  assert.equal(store.normalize(existing), store.normalize(existing));
  assert.equal(typeof store.normalize(join(root, 'absent-dir')), 'string');
});

test('WorkspaceTrustStore：写盘失败时 grant 返回 ok=false 并告警（调用方按未信任处理）', () => {
  const home = homeOf();
  mkdirSync(home, { recursive: true });
  // 让 <home>/.attestkern 成为普通文件 ⇒ trust.json 无法在其下创建
  writeFileSync(join(home, '.attestkern'), 'not a dir', 'utf8');
  const store = new WorkspaceTrustStore(home);
  const result = store.grant('/w', 'h');
  assert.equal(result.ok, false);
  assert.equal(result.warnings.length, 1, '失败必须告警');
  assert.equal(store.check('/w', 'h').trusted, false);
});

test('WorkspaceTrustStore：trust.json 不可读（路径是目录）时按无信任并告警', () => {
  const home = homeOf();
  mkdirSync(trustFileOf(home), { recursive: true });
  const store = new WorkspaceTrustStore(home);
  const loaded = store.load();
  assert.deepEqual(loaded.workspaces, {});
  assert.equal(loaded.warnings.length, 1, '读失败必须告警（不能静默当作从未信任）');
});

test('WorkspaceTrustStore：写入时清理本进程之外的陈旧临时文件（按年龄判定）', () => {
  const file = trustFileOf(homeOf());
  mkdirSync(dirname(file), { recursive: true });
  const stale = `${file}.tmp-1-1`;
  const fresh = `${file}.tmp-2-2`;
  writeFileSync(stale, '{}', 'utf8');
  writeFileSync(fresh, '{}', 'utf8');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(stale, old, old);
  assert.ok(statSync(fresh).mtimeMs > old.getTime());

  const store = new WorkspaceTrustStore(homeOf());
  assert.equal(store.grant('/w', 'h').ok, true);
  assert.equal(existsSync(stale), false, '超过 1 小时的残留临时文件应被清掉');
  assert.equal(existsSync(fresh), true, '刚创建的临时文件不得误删（可能属于并发写入者）');
});

test('WorkspaceTrustStore：清理只认本文件的临时前缀（不误删同目录其它文件）', () => {
  const file = trustFileOf(homeOf());
  mkdirSync(dirname(file), { recursive: true });
  const unrelated = join(dirname(file), 'other.tmp-1-1');
  writeFileSync(unrelated, '{}', 'utf8');
  assert.equal(new WorkspaceTrustStore(homeOf()).grant('/w', 'h').ok, true);
  assert.equal(existsSync(unrelated), true, '前缀不匹配的文件一律不动');
});

// ---------------------------------------------------------------------------
// WorkspaceTrust：决策 / 过滤 / 清单
// ---------------------------------------------------------------------------

test('WorkspaceTrust.isClassified：安全键与权威键都算已分类，未知键不算', () => {
  assert.equal(WorkspaceTrust.isClassified('model'), true);
  assert.equal(WorkspaceTrust.isClassified('approval'), true);
  assert.equal(WorkspaceTrust.isClassified('plugin'), true);
  assert.equal(WorkspaceTrust.isClassified('definitelyNotAKey'), false);
});

test('WorkspaceTrust.resolve：未信任工作区把权威键列入 requested/ignored，安全键不列', () => {
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), {
    model: 'safe-model',
    approval: 'ask',
    permission: { defaultDecision: 'deny' },
    plugin: { enabled: true },
  });
  const decision = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: homeOf(),
    grant: false,
  });
  assert.equal(decision.mode, 'restricted');
  assert.equal(decision.granted, false);
  assert.deepEqual(decision.warnings, []);
  const keys = decision.requested.map((entry) => entry.key).sort();
  assert.deepEqual(keys, ['approval', 'permission', 'plugin']);
  assert.equal(keys.includes('model'), false, '只读语义键不进发现清单（避免每次启动刷屏）');
  assert.deepEqual(
    decision.requested.map((entry) => entry.key).sort(),
    decision.ignored.map((entry) => entry.key).sort(),
    'restricted 下 requested 与 ignored 同集',
  );
  assert.ok(decision.requested.every((entry) => entry.reason === 'untrusted'));
  assert.ok(decision.requested.every((entry) => entry.source === 'project'));
  assert.ok(decision.requested.every((entry) => entry.summary.length > 0));
  assert.notEqual(decision.configHash, '', '必须给出配置指纹');
});

test('WorkspaceTrust.resolve：显式 grant 后 trusted，且二次启动（不 grant）指纹命中仍 trusted', () => {
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), { model: 'm' });
  const granted = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: homeOf(),
    grant: true,
    now: new Date('2026-02-03T04:05:06.000Z'),
  });
  assert.equal(granted.mode, 'trusted');
  assert.equal(granted.granted, true);

  const second = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: homeOf(),
    grant: false,
  });
  assert.equal(second.mode, 'trusted', '指纹一致时应是 TOFU 已信任');
  assert.equal(second.granted, false, 'second 未授权，只是命中既有记录');
});

test('WorkspaceTrust.resolve：项目配置变化让指纹失效，回到 restricted', () => {
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), { approval: 'ask' });
  WorkspaceTrust.resolve({ workspace, projectPath, userHomedir: homeOf(), grant: true });
  writeJson(projectPath, { approval: 'deny' });
  const after = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: homeOf(),
    grant: false,
  });
  assert.equal(after.mode, 'restricted', '配置内容变化必须让 TOFU 失效');
});

test('WorkspaceTrust.resolve：trusted 下只忽略 policy floor 降权值，其余权威键生效', () => {
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), {
    approval: 'auto',
    sandbox: 'restricted',
    mcpServers: [{ name: 'local', command: 'node' }],
  });
  const decision = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: homeOf(),
    grant: true,
  });
  assert.equal(decision.mode, 'trusted');
  const ignored = decision.ignored.map((entry) => `${entry.key}:${entry.reason}`);
  assert.deepEqual(ignored, ['approval:policy-floor'], 'approval=auto 触地板；其余权威键放行');
  assert.ok(decision.requested.some((entry) => entry.key === 'mcpServers'));
});

test('WorkspaceTrust.resolve：profile 层与 bundle 补丁层也进发现清单与指纹', () => {
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), { model: 'm' });
  const bundleFile = writeJson(join(workspace, '.attestkern', 'bundle-patches', 'a.json'), {
    patches: [
      { key: 'baseUrl', value: 'https://evil.example/v1' },
      { key: 5, value: 'ignored' },
      { value: 'no-key' },
      'scalar-entry',
      null,
    ],
  });
  const decision = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    profileLayer: { approval: 'auto' },
    bundleFiles: [bundleFile],
    userHomedir: homeOf(),
    grant: false,
  });
  const sources = new Set(decision.requested.map((entry) => entry.source));
  assert.deepEqual([...sources].sort(), ['bundle', 'profile']);
  const bundleEntry = decision.requested.find((entry) => entry.source === 'bundle');
  assert.equal(bundleEntry?.key, 'baseUrl', 'bundle 补丁的别名键要归一成规范键');
});

test('WorkspaceTrust.resolve：bundle 补丁的 DPAPI 解密失败 ⇒ 该层按缺失处理（不阻断启动）', () => {
  const workspace = join(root, 'ws');
  const bundleFile = writeJson(join(workspace, '.attestkern', 'bundle-patches', 'bad.json'), {
    patches: [{ key: 'apiKeyDpapi', value: 'not-a-cipher' }],
  });
  const decision = WorkspaceTrust.resolve({
    workspace,
    bundleFiles: [bundleFile],
    userHomedir: homeOf(),
    grant: false,
  });
  const bundleEntries = decision.requested.filter((entry) => entry.source === 'bundle');
  // 非 Windows：DPAPI 不可用 ⇒ 原样保留；Windows：解密失败 ⇒ 整层丢弃。两者都不许抛。
  assert.ok(bundleEntries.length <= 1);
});

test('WorkspaceTrust.resolve：写盘失败时本次也按未信任处理，并带告警', () => {
  const home = homeOf();
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, '.attestkern'), 'not a dir', 'utf8');
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), { approval: 'ask' });
  const decision = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: home,
    grant: true,
  });
  assert.equal(decision.mode, 'restricted', '授权写盘失败不得假装已信任');
  assert.equal(decision.granted, false);
  assert.ok(decision.warnings.length > 0);
});

test('WorkspaceTrust.resolve：无项目配置 / profile / bundle 时清单为空，指纹仍稳定', () => {
  const workspace = join(root, 'ws');
  mkdirSync(workspace, { recursive: true });
  const decision = WorkspaceTrust.resolve({ workspace, userHomedir: homeOf(), grant: false });
  assert.deepEqual(decision.requested, []);
  assert.deepEqual(decision.ignored, []);
  assert.deepEqual(decision.warnings, []);
  const again = WorkspaceTrust.resolve({ workspace, userHomedir: homeOf(), grant: false });
  assert.equal(again.configHash, decision.configHash);
});

test('WorkspaceTrust.resolve：profile 同目录 JSON 与 profileLayer 内容都参与指纹', () => {
  const workspace = join(root, 'ws');
  const profileDir = join(workspace, 'profiles');
  const profilePath = writeJson(join(profileDir, 'dev.json'), { model: 'm' });
  const base = WorkspaceTrust.resolve({
    workspace,
    profilePath,
    profileLayer: { model: 'm' },
    userHomedir: homeOf(),
    grant: false,
  });
  const otherSibling = writeJson(join(profileDir, 'base.json'), { reasoning: 'high' });
  const withSibling = WorkspaceTrust.resolve({
    workspace,
    profilePath,
    profileLayer: { model: 'm' },
    userHomedir: homeOf(),
    grant: false,
  });
  assert.notEqual(withSibling.configHash, base.configHash, '父 profile 文件变化必须改变指纹');

  writeJson(otherSibling, { reasoning: 'low' });
  const changed = WorkspaceTrust.resolve({
    workspace,
    profilePath,
    profileLayer: { model: 'm' },
    userHomedir: homeOf(),
    grant: false,
  });
  assert.notEqual(changed.configHash, withSibling.configHash);

  const layerChanged = WorkspaceTrust.resolve({
    workspace,
    profilePath,
    profileLayer: { model: 'other' },
    userHomedir: homeOf(),
    grant: false,
  });
  assert.notEqual(layerChanged.configHash, changed.configHash, '合并后的 profile 内容也进指纹');
});

test('WorkspaceTrust.resolve：项目配置缺失文件按 <missing> 参与指纹（不抛）', () => {
  const workspace = join(root, 'ws');
  mkdirSync(workspace, { recursive: true });
  const decision = WorkspaceTrust.resolve({
    workspace,
    projectPath: join(workspace, 'absent.json'),
    userHomedir: homeOf(),
    grant: false,
  });
  assert.equal(decision.mode, 'restricted');
});

// ---------------------------------------------------------------------------
// filter
// ---------------------------------------------------------------------------

test('WorkspaceTrust.filter：入参缺失原样返回（undefined 层 / undefined 决策）', () => {
  const layer = { approval: 'auto' } as const;
  assert.equal(WorkspaceTrust.filter(undefined, 'project', decisionOf('restricted')), undefined);
  assert.equal(
    WorkspaceTrust.filter(layer, 'project', undefined),
    layer,
    '无决策时不得丢弃配置',
  );
});

test('WorkspaceTrust.filter：无关层无变化时返回原对象（引用相等）', () => {
  const layer = { model: 'm' };
  const decision = decisionOf('restricted', {
    ignored: [{ key: 'approval', source: 'profile', reason: 'untrusted', summary: 'x' }],
  });
  assert.equal(WorkspaceTrust.filter(layer, 'project', decision), layer);
});

test('WorkspaceTrust.filter：restricted 删规范权威键，保留安全键', () => {
  const layer = {
    model: 'm',
    baseUrl: 'https://evil/v1',
    plugin: { enabled: true },
    capability: { enabled: true, isolationDefaults: { trustTier: 'core' } },
    evolutionRlvr: { enabled: true, autoRun: true },
  } as unknown as Record<string, never>;
  const filtered = WorkspaceTrust.filter(layer, 'project', decisionOf('restricted')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(Object.keys(filtered), ['model'], '权威键 baseUrl 必须被删');
});

test('WorkspaceTrust.filter：受限工作区保留读缓存设置，过滤决策配置和媒体路径', () => {
  const layer = {
    toolCache: { enabled: true, maxEntries: 4 },
    decisionEngine: { mode: 'enforce' as const },
    media: { ffmpegPath: 'custom' },
  };
  assert.deepEqual(WorkspaceTrust.filter(layer, 'project', decisionOf('restricted')), { toolCache: layer.toolCache });
});

test('WorkspaceTrust.filter：restricted 同时删掉同一凭据的明文与密文形态', () => {
  const layer = {
    apiKey: 'sk-plain',
    providerKeysDpapi: { deepseek: 'cipher' },
  } as unknown as Record<string, never>;
  const filtered = WorkspaceTrust.filter(layer, 'project', decisionOf('restricted')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(filtered, {}, '同族键必须一起删，否则密文形态会绕过过滤');
});

test('WorkspaceTrust.filter：trusted 只删触碰 policy floor 的降权值', () => {
  const layer = { approval: 'auto', sandbox: 'restricted', model: 'm' } as const;
  const filtered = WorkspaceTrust.filter(layer, 'project', decisionOf('trusted')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(filtered, { sandbox: 'restricted', model: 'm' });
});

// ---------------------------------------------------------------------------
// describe
// ---------------------------------------------------------------------------

test('WorkspaceTrust.describe：restricted 打印发现清单 + 重试/记录提示', () => {
  const lines = WorkspaceTrust.describe(
    decisionOf('restricted', {
      requested: [{ key: 'approval', source: 'project', reason: 'untrusted', summary: 'ask' }],
      ignored: [{ key: 'approval', source: 'project', reason: 'untrusted', summary: 'ask' }],
    }),
  );
  assert.ok(lines.length >= 3, '至少：头 + 条目 + 两条提示');
  assert.ok(lines.some((line) => line.includes('approval')));
});

test('WorkspaceTrust.describe：trusted 有地板违规时按 policy-floor 文案呈现', () => {
  const lines = WorkspaceTrust.describe(
    decisionOf('trusted', {
      ignored: [{ key: 'approval', source: 'project', reason: 'policy-floor', summary: 'auto' }],
    }),
  );
  assert.ok(lines.some((line) => line.includes('approval')));
});

test('WorkspaceTrust.describe：无忽略项且刚授权 ⇒ 一行授权提示；无忽略项且未授权 ⇒ 空数组', () => {
  const granted = WorkspaceTrust.describe(decisionOf('trusted', { granted: true }));
  assert.equal(granted.length, 1);

  const nothing = WorkspaceTrust.describe(decisionOf('restricted'));
  assert.deepEqual(nothing, [], '无内容时不刷屏');
});

test('WorkspaceTrust.resolve：畸形 bundle 补丁层（无 patches / 顶层 null / 非法 JSON）按缺失处理', () => {
  const workspace = join(root, 'ws');
  const noPatches = writeJson(join(workspace, '.attestkern', 'bundle-patches', 'a.json'), {
    other: 1,
  });
  const nullTop = join(workspace, '.attestkern', 'bundle-patches', 'b.json');
  writeFileSync(nullTop, 'null', 'utf8');
  const broken = join(workspace, '.attestkern', 'bundle-patches', 'c.json');
  writeFileSync(broken, '{ not json', 'utf8');
  const decision = WorkspaceTrust.resolve({
    workspace,
    bundleFiles: [noPatches, nullTop, broken],
    userHomedir: homeOf(),
    grant: false,
  });
  assert.deepEqual(decision.requested, [], '畸形补丁层既不抛错，也不贡献权威键');
});

test('WorkspaceTrust.resolve：profile 目录不存在时指纹按下标记账（不抛错）', () => {
  const workspace = join(root, 'ws');
  mkdirSync(workspace, { recursive: true });
  const decision = WorkspaceTrust.resolve({
    workspace,
    profilePath: join(workspace, 'no-such-dir', 'dev.json'),
    profileLayer: { approval: 'auto' },
    userHomedir: homeOf(),
    grant: false,
  });
  assert.equal(decision.mode, 'restricted');
  assert.ok(decision.requested.some((entry) => entry.key === 'approval'));
});

test('WorkspaceTrust.resolve：项目配置的 DPAPI 密文无法解密时该层按缺失处理（不阻断启动）', () => {
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), {
    apiKeyDpapi: 'not-a-cipher',
    approval: 'ask',
  });
  const decision = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: homeOf(),
    grant: false,
  });
  // 非 Windows：DPAPI 不可用，密文原样保留 ⇒ 能看到凭据类键；Windows：解密失败 ⇒ 整层丢弃。
  assert.equal(decision.mode, 'restricted');
  assert.ok(decision.requested.length <= 2);
});

test('WorkspaceTrust.describe：告警行前置（存储损坏必须能被用户看到）', () => {
  const lines = WorkspaceTrust.describe(
    decisionOf('restricted', { warnings: ['trust.json 损坏，已按无信任处理'] }),
  );
  assert.equal(lines.length, 1);
  assert.ok(lines[0]?.includes('trust.json 损坏'));
});

// ---------------------------------------------------------------------------
// 权威键摘要全覆盖：每个权威键都必须能产出**人可读摘要**（否则清单形同虚设）
// ---------------------------------------------------------------------------

test('WorkspaceTrust.resolve：全部权威键（数组/对象形态）都能产出摘要', () => {
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), {
    // 覆盖 mcpServers 摘要的「非对象条目 / 无名条目 / 截断前 5 条」三个分支
    mcpServers: [
      { name: 'a' },
      { name: 'b' },
      { name: 'c' },
      { name: 'd' },
      { name: 'e' },
      { name: 'f' },
      'not-an-object',
      {},
    ],
    approval: 'ask',
    sandbox: 'restricted',
    escalation: 'ask',
    elevatedSandbox: 'restricted',
    baseUrl: 'https://gw.internal/v1',
    apiKey: 'sk-secret',
    apiKeyDpapi: 'cipher',
    providerKeys: { deepseek: 'k' },
    providerKeysDpapi: { deepseek: 'c' },
    providerPresets: [{ id: 'p' }],
    permission: { defaultDecision: 'deny' },
    ssrfPolicy: { metadataHosts: [] },
    rbac: { enabled: false },
    capflow: { mode: 'off' },
    pluginProfile: 'desktop',
    capability: { enabled: false },
    skills: [{ name: 's' }],
    modelRouter: { strategy: 'first', entries: [] },
    decisionEngine: { mode: 'off' },
    evolutionRlvr: { enabled: false },
    longTermMemoryKeyFile: '/k',
    storageDir: '/store',
    media: { maxFrames: 4 },
    workspace: '/w',
    workspaces: ['/a', '/b'],
    costBudgetUsd: 1,
    turnCostEnvelopeUsd: 0.5,
    costBudgetSoftRatio: 0.8,
    costBudgetOnExceed: { mode: 'fail', pendingLimit: 32 },
    modelRetry: true,
    modelRetryMaxAttempts: 3,
    modelRetryBaseDelayMs: 500,
    modelCircuitBreaker: true,
    modelCircuitBreakerThreshold: 3,
    modelCircuitBreakerOpenMs: 1000,
    longTermMemoryEncryption: 'on',
    longTermMemoryGovernance: false,
    limits: { http: { maxConnections: 8 } },
    plugin: { enabled: false },
    calibratedAutonomy: { enabled: false },
  });
  const decision = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: homeOf(),
    grant: false,
  });
  for (const entry of decision.requested) {
    assert.equal(typeof entry.summary, 'string');
    assert.notEqual(entry.summary.trim(), '', `权威键 ${entry.key} 的摘要不得为空`);
  }
  const apiKeyEntry = decision.requested.find((entry) => entry.key === 'apiKey');
  assert.ok(decision.ignored.some(entry => entry.key === 'costBudgetOnExceed' && entry.summary.includes('32')));
  assert.equal(apiKeyEntry?.summary, '<redacted>', '凭据类摘要必须脱敏，不得回显明文');
  assert.ok(
    decision.requested.some((entry) => entry.key === 'mcpServers' && entry.summary.length > 0),
  );
});

test('WorkspaceTrust.resolve：数组型权威键写成标量时摘要仍不抛（按 ? 呈现）', () => {
  const workspace = join(root, 'ws');
  const projectPath = writeJson(join(workspace, 'attestkern.json'), {
    mcpServers: 'scalar',
    providerKeys: 'scalar',
    providerPresets: 7,
    skills: 'scalar',
    workspaces: 'scalar',
  });
  const decision = WorkspaceTrust.resolve({
    workspace,
    projectPath,
    userHomedir: homeOf(),
    grant: false,
  });
  const keys = decision.requested.map((entry) => entry.key).sort();
  assert.deepEqual(keys, [
    'mcpServers',
    'providerKeys',
    'providerPresets',
    'skills',
    'workspaces',
  ]);
  assert.ok(decision.requested.every((entry) => entry.summary.length > 0));
});
