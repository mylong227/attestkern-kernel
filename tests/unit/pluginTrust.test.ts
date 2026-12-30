/**
 * R4/p02-2 判据：插件装载信任**不得**取自工作区可写清单的自述 `source`。
 *
 * 攻击面（修复前）：默认插件目录 `<workspaceRoot>/.attestkern/plugins` 在工作区内、`write_file`
 * 可写；把清单 `source` 从 `remote` 改成 `local`，装载器就改走宿主 `import()`（全权限同进程），
 * 绕过 Worker 与 OS 沙箱。修复：`PluginRegistry.install` 把「安装器判定的来源 + 清单摘要」写进
 * 用户级信任记录（`AttestHome`），装载期还需复核当前批准代次和整个制品摘要。
 *
 * 本套用例钉住：
 *  1. install 写记录（name → source + 摘要），记录在临时家目录（不污染真实 `~/.attestkern`）；
 *  2. 默认工作区目录：无记录 / 摘要不符 / 记录损坏 ⇒ 按不可信（Worker）处理 **且留日志**；
 *  3. 旧式记录和自定义目录均不能只凭清单取得宿主信任。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PluginReleaseStore } from '../../src/kernel/plugin/pluginReleaseStore.ts';
import { afterEach, test, vi } from 'vitest';

import { PluginLoader } from '../../src/kernel/plugin/pluginLoader.ts';
import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';
import { PluginTrustStore } from '../../src/kernel/plugin/pluginTrustStore.ts';
import { RemotePlugin } from '../../src/kernel/plugin/worker/remotePlugin.ts';
import type { PluginManager } from '../../src/kernel/plugin/pluginManager.ts';
import type { Plugin } from '../../src/contracts/ports/plugin/plugin.ts';
import type { RegistrySource } from '../../src/kernel/plugin/registrySourcesShared.ts';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

const workspaceOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-trust-'));
  roots.push(root);
  return root;
};

/** 写一个可装载的本地插件目录，返回清单正文。 */
const writePlugin = (
  pluginsDir: string,
  name: string,
  source: 'bundled' | 'local' | 'remote',
): string => {
  const dir = join(pluginsDir, name);
  mkdirSync(dir, { recursive: true });
  const manifestText = JSON.stringify({ name, version: '0.1.0', source, entry: 'index.mjs' });
  writeFileSync(join(dir, 'attestkern.plugin.json'), manifestText, 'utf8');
  writeFileSync(
    join(dir, 'index.mjs'),
    `export default { meta: { name: ${JSON.stringify(name)} }, apply: () => undefined };\n`,
    'utf8',
  );
  return manifestText;
};

/** 记录注册结果的最小 PluginManager 替身（只关心「进了哪个装载档」）。 */
const managerOf = (): {
  readonly manager: PluginManager;
  readonly registered: Plugin[];
} => {
  const registered: Plugin[] = [];
  const manager = {
    names: (): string[] => registered.map((plugin) => plugin.meta.name),
    register: async (plugin: Plugin): Promise<void> => {
      registered.push(plugin);
    },
  } as unknown as PluginManager;
  return { manager, registered };
};

/** 默认工作区插件目录（`<root>/.attestkern/plugins`）。 */
const defaultPluginsDirOf = (workspace: string): string =>
  join(workspace, '.attestkern', 'plugins');

/** 捕获 logger 写入的 stderr（判据：不可信降档不得静默）。 */
const captureStderr = (): { readonly lines: string[] } => {
  const lines: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown): boolean => {
    lines.push(String(chunk));
    return true;
  });
  return { lines };
};

test('install 写宿主信任记录：name → 安装器判定来源 + 清单摘要（用户级，不在工作区）', async () => {
  const workspace = workspaceOf();
  const home = workspaceOf();
  const pluginsDir = join(workspace, 'plugins');
  const sourceDir = join(workspace, 'sources', 'installed-one');
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, 'index.js'), 'export default {};\n', 'utf8');
  const source = {
    kind: 'local' as const,
    search: async () => [],
    get: async () => ({
      manifest: { name: 'installed-one', version: '0.1.0', source: 'remote' as const },
      installFrom: { kind: 'path' as const, path: sourceDir },
      source: 'local' as const,
    }),
  } satisfies RegistrySource;
  const registry = new PluginRegistry({ pluginsDir, registryUrl: '', sources: [source], home });

  await registry.install('installed-one');

  const installedManifest = readFileSync(
    join(pluginsDir, 'installed-one', 'attestkern.plugin.json'),
    'utf8',
  );
  // 清单来源被改写为安装器判定值（既有 P1-1 行为不变）。
  assert.match(installedManifest, /"source": "local"/u);
  // 记录落在临时家目录（<home>/.attestkern/plugin-trust.json），不在工作区。
  const recordPath = join(home, '.attestkern', PluginTrustStore.FILE_NAME);
  const record = JSON.parse(readFileSync(recordPath, 'utf8')) as {
    readonly version?: unknown;
    readonly plugins?: Record<string, { readonly source?: unknown; readonly manifestDigest?: unknown }>;
  };
  const store = new PluginReleaseStore({ pluginsDir, home });
  const key = store.scope + '/installed-one';
  assert.equal(record.version, 1);
  assert.equal(record.plugins?.[key]?.source, 'local');
  assert.equal(
    record.plugins?.[key]?.manifestDigest,
    PluginTrustStore.digestOf(installedManifest),
    '记录里的摘要必须等于写盘清单正文的摘要',
  );
  // 决策面与记录一致。
  const decision = store.trust.decide('installed-one', installedManifest);
  assert.equal(decision.trusted, true);
  assert.equal(decision.source, 'local');
  assert.equal(decision.releaseId, store.current('installed-one')?.id);
});

test('默认工作区目录：无记录 ⇒ 按不可信（Worker）处理且留日志（一次 write_file 无法换档）', async () => {
  const workspace = workspaceOf();
  const home = workspaceOf();
  const pluginsDir = defaultPluginsDirOf(workspace);
  // 攻击形态：清单自述 local（模型写盘把 remote 改成 local）。
  writePlugin(pluginsDir, 'forged-local', 'local');
  const { manager, registered } = managerOf();
  const stderr = captureStderr();

  const loaded = await PluginLoader.loadInstalledPlugins(
    manager,
    pluginsDir,
    () => undefined,
    undefined,
    workspace,
    home,
  );

  assert.deepEqual(loaded, ['forged-local']);
  assert.equal(registered.length, 1);
  assert.ok(registered[0] instanceof RemotePlugin, '无安装记录 ⇒ 必须进 Worker，不得宿主 import');
  assert.ok(
    stderr.lines.some((line) => line.includes('plugin.load.untrusted_source')),
    '降档必须留日志（不得静默）',
  );
  assert.ok(stderr.lines.some((line) => line.includes('record-missing')));
});

test('默认工作区目录：仅有旧式清单摘要 ⇒ 降权 Worker，入口字节不能擅自获批', async () => {
  const workspace = workspaceOf();
  const home = workspaceOf();
  const pluginsDir = defaultPluginsDirOf(workspace);
  const manifestText = writePlugin(pluginsDir, 'trusted-one', 'local');
  new PluginTrustStore(home).record('trusted-one', 'local', manifestText);
  writeFileSync(join(pluginsDir, 'trusted-one', 'index.mjs'), 'throw new Error("unapproved")');
  const { manager, registered } = managerOf();
  const stderr = captureStderr();

  const loaded = await PluginLoader.loadInstalledPlugins(
    manager,
    pluginsDir,
    () => undefined,
    undefined,
    workspace,
    home,
  );

  assert.deepEqual(loaded, ['trusted-one']);
  assert.equal(registered.length, 1);
  assert.equal(
    registered[0] instanceof RemotePlugin,
    true,
    '未经制品审批的代码不能进宿主',
  );
  assert.equal(registered[0]?.meta.name, 'trusted-one');
  assert.equal(
    stderr.lines.some((line) => line.includes('plugin.load.untrusted_source')),
    true,
    '旧式记录降权时必须告警',
  );
});

test('默认工作区目录：安装后清单被改写（摘要不符）⇒ Worker 且日志给出 digest-mismatch', async () => {
  const workspace = workspaceOf();
  const home = workspaceOf();
  const pluginsDir = defaultPluginsDirOf(workspace);
  const manifestText = writePlugin(pluginsDir, 'rewritten', 'remote');
  new PluginTrustStore(home).record('rewritten', 'remote', manifestText);
  // 模型改写：把 remote 翻成 local（远端插件由此从 Worker 变宿主执行——修复前即提权路径）。
  writeFileSync(
    join(pluginsDir, 'rewritten', 'attestkern.plugin.json'),
    JSON.stringify({ name: 'rewritten', version: '0.1.0', source: 'local', entry: 'index.mjs' }),
    'utf8',
  );
  const { manager, registered } = managerOf();
  const stderr = captureStderr();

  const loaded = await PluginLoader.loadInstalledPlugins(
    manager,
    pluginsDir,
    () => undefined,
    undefined,
    workspace,
    home,
  );

  assert.deepEqual(loaded, ['rewritten']);
  assert.ok(registered[0] instanceof RemotePlugin, '摘要不符 ⇒ 不可信');
  assert.ok(stderr.lines.some((line) => line.includes('digest-mismatch')));
});

test('默认工作区目录：记录损坏 ⇒ 全部按不可信处理并告警（不静默、不拒绝加载）', async () => {
  const workspace = workspaceOf();
  const home = workspaceOf();
  const pluginsDir = defaultPluginsDirOf(workspace);
  writePlugin(pluginsDir, 'corrupt-record', 'local');
  const recordPath = join(home, '.attestkern', PluginTrustStore.FILE_NAME);
  mkdirSync(join(home, '.attestkern'), { recursive: true });
  writeFileSync(recordPath, '{not-json', 'utf8');
  const { manager, registered } = managerOf();
  const stderr = captureStderr();

  const loaded = await PluginLoader.loadInstalledPlugins(
    manager,
    pluginsDir,
    () => undefined,
    undefined,
    workspace,
    home,
  );

  assert.deepEqual(loaded, ['corrupt-record']);
  assert.ok(registered[0] instanceof RemotePlugin);
  assert.ok(stderr.lines.some((line) => line.includes('record-corrupt')));
});

test('自定义 plugin.dir ⇒ 清单自述 local 不能取得宿主信任', async () => {
  const workspace = workspaceOf();
  const opsDir = join(workspace, 'ops-plugins');
  writePlugin(opsDir, 'dev-plugin', 'local');
  const { manager, registered } = managerOf();

  const loaded = await PluginLoader.loadInstalledPlugins(
    manager,
    opsDir,
    () => undefined,
    undefined,
    workspace,
    workspaceOf(),
  );

  assert.deepEqual(loaded, ['dev-plugin']);
  assert.equal(registered[0] instanceof RemotePlugin, true, '裸目录只允许 Worker');
});

test('宿主无法保存记录时首装失败，不能留下看似可用的插件', async () => {
  const workspace = workspaceOf();
  const home = workspaceOf();
  // 把 <home>/.attestkern 做成普通文件 ⇒ 记录目录建不出来（不可写场景的确定性替身）。
  writeFileSync(join(home, '.attestkern'), 'not-a-dir', 'utf8');
  const pluginsDir = join(workspace, 'plugins');
  const sourceDir = join(workspace, 'sources', 'no-record');
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, 'index.js'), 'export default {};\n', 'utf8');
  const source = {
    kind: 'local' as const,
    search: async () => [],
    get: async () => ({
      manifest: { name: 'no-record', version: '0.1.0' },
      installFrom: { kind: 'path' as const, path: sourceDir },
      source: 'local' as const,
    }),
  } satisfies RegistrySource;
  const registry = new PluginRegistry({ pluginsDir, registryUrl: '', sources: [source], home });
  await assert.rejects(registry.install('no-record'));
  assert.equal(existsSync(join(pluginsDir, 'no-record')), false);
  const decision = new PluginTrustStore(home).decide('no-record', '');
  assert.equal(decision.trusted, false, '没有记录 ⇒ 下次装载按不可信处理');
  assert.equal(decision.code, 'record-missing');
});

test('PluginTrustStore：未知版本 / 摘要不符都按不可信处理（fail-closed，问题码机读）', () => {
  const home = workspaceOf();
  const store = new PluginTrustStore(home);
  const recordPath = join(home, '.attestkern', PluginTrustStore.FILE_NAME);
  mkdirSync(join(home, '.attestkern'), { recursive: true });
  writeFileSync(
    recordPath,
    JSON.stringify({ version: 99, plugins: {} }),
    'utf8',
  );
  const unknownVersion = store.decide('x', '{}');
  assert.equal(unknownVersion.trusted, false);
  assert.equal(unknownVersion.code, 'record-unknown-version');
  for (const corrupt of [null, { version: 1, plugins: { x: null } }]) {
    writeFileSync(recordPath, JSON.stringify(corrupt));
    assert.equal(store.decide('x', '{}').code, 'record-corrupt');
    const replacement = store.record('known', 'local', '{}');
    assert.equal(replacement.ok, true);
    assert.equal(replacement.warnings.length, 1);
    assert.equal(store.decide('x', '{}').trusted, false);
    assert.equal(store.decide('known', '{}').trusted, true);
  }

  writeFileSync(recordPath, JSON.stringify({ version: 1, plugins: {} }), 'utf8');
  const missing = store.decide('x', '{}');
  assert.equal(missing.code, 'record-missing');
});
