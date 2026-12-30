/**
 * 域 A / plugin 补测（二）：清单与验签、Profile 持久化与激活、注册表安装、来源与 Worker 启动参数。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import type { PluginDescriptor, PluginManifest } from '../../../src/kernel/plugin/manifest.ts';
import { Manifest } from '../../../src/kernel/plugin/manifest.ts';
import { DANGEROUS_PERMISSIONS, Permission } from '../../../src/kernel/plugin/permission.ts';
import { CanonicalManifest } from '../../../src/kernel/plugin/canonicalManifest.ts';
import { BundledSource } from '../../../src/kernel/plugin/bundledSource.ts';
import { FileRegistrySource } from '../../../src/kernel/plugin/fileRegistrySource.ts';
import { LocalDirSource } from '../../../src/kernel/plugin/localDirSource.ts';
import { PluginLoader } from '../../../src/kernel/plugin/pluginLoader.ts';
import { PluginManager } from '../../../src/kernel/plugin/pluginManager.ts';
import { Container } from '../../../src/kernel/composition/container.ts';
import { PluginProfileStore } from '../../../src/kernel/plugin/pluginProfileStore.ts';
import { PluginRegistry } from '../../../src/kernel/plugin/pluginRegistry.ts';
import { PluginSignature } from '../../../src/kernel/plugin/pluginSignature.ts';
import { RemoteHttpSource } from '../../../src/kernel/plugin/remoteHttpSource.ts';
import { RegistrySourcesShared } from '../../../src/kernel/plugin/registrySourcesShared.ts';
import { WorkerSpawnSpecBuilder } from '../../../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts';
import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';

import { AsciiTempDirectory } from '../../fixtures/asciiTempDirectory.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = new AsciiTempDirectory().create('attestkern-cov-a-');
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

const manifestOf = (
  name: string,
  overrides: Partial<PluginManifest> = {},
): PluginManifest => ({ name, version: '0.1.0', ...overrides });

const writePlugin = (
  pluginsDir: string,
  name: string,
  manifestOverrides: Partial<PluginManifest> = {},
  entryBody = 'export default { meta: { name: "x" }, apply: () => {} };\n',
): string => {
  const dir = join(pluginsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'attestkern.plugin.json'),
    JSON.stringify(manifestOf(name, manifestOverrides)),
    'utf8',
  );
  writeFileSync(join(dir, manifestOverrides.entry ?? 'index.js'), entryBody, 'utf8');
  return dir;
};

interface KeyMaterial {
  readonly ssh: string;
  readonly sign: (payload: string) => string;
}

const keyPairOf = (): KeyMaterial => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const raw = der.subarray(der.length - 32);
  const algorithm = Buffer.from('ssh-ed25519', 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(algorithm.length, 0);
  const keyLength = Buffer.alloc(4);
  keyLength.writeUInt32BE(raw.length, 0);
  return {
    ssh: `ssh-ed25519 ${Buffer.concat([length, algorithm, keyLength, raw]).toString('base64')}`,
    sign: (payload: string) => cryptoSign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64'),
  };
};

// ------------------------------ Permission / Manifest ------------------------------

test('Permission / Manifest：白名单 / 危险集 / 查询匹配 / 权限校验 fail-closed', () => {
  assert.equal(Permission.isPluginPermission('fs.read'), true);
  assert.equal(Permission.isPluginPermission('fs.unknown'), false);
  assert.equal(DANGEROUS_PERMISSIONS.has('proc.exec'), true);
  assert.equal(DANGEROUS_PERMISSIONS.has('fs.read'), false);

  assert.deepEqual(Manifest.validateManifestPermissions(manifestOf('a', { permissions: ['fs.read', 'net.connect'] })), [
    'fs.read',
    'net.connect',
  ]);
  assert.deepEqual(Manifest.validateManifestPermissions(manifestOf('no-perms')), []);
  assert.throws(
    () => Manifest.validateManifestPermissions(manifestOf('bad', { permissions: ['root.all'] })),
    /未知权限/u,
  );
  assert.equal(Manifest.manifestHasDangerous(manifestOf('a', { permissions: ['fs.write'] })), true);
  assert.equal(Manifest.manifestHasDangerous(manifestOf('a', { permissions: ['fs.read'] })), false);
  assert.equal(Manifest.manifestHasDangerous(manifestOf('a')), false);
  assert.equal(Manifest.manifestMatches('GIT', manifestOf('github-tools')), true);
  assert.equal(Manifest.manifestMatches('search', manifestOf('github-tools', { description: 'Search repos' })), true);
  assert.equal(Manifest.manifestMatches('zzz', manifestOf('github-tools')), false);
});

test('CanonicalManifest / PluginSignature：签名口径与 Ed25519 验签', () => {
  const canonical = CanonicalManifest.of({
    zeta: 1,
    alpha: { b: 2, a: 1 },
    signature: 'hmac',
    signatureEd25519: 'ed',
  });
  assert.equal(canonical.includes('signature'), false);
  assert.equal(canonical, '{"alpha":{"a":1,"b":2},"zeta":1}');

  assert.deepEqual(PluginSignature.verify(manifestOf('unsigned')), { ok: true });

  const identity = keyPairOf();
  const base = manifestOf('signed', {
    publisherPublicKey: identity.ssh,
  } as unknown as Partial<PluginManifest>);
  const signature = identity.sign(CanonicalManifest.of(base as unknown as Record<string, unknown>));
  const signed = { ...base, signatureEd25519: signature } as unknown as PluginManifest;
  assert.deepEqual(PluginSignature.verify(signed), { ok: true });
  assert.equal(PluginSignature.assert(signed), undefined);

  const missingKey = { ...signed, publisherPublicKey: undefined } as unknown as PluginManifest;
  assert.equal(PluginSignature.verify(missingKey).ok, false);
  assert.throws(() => PluginSignature.assert(missingKey), /验签失败/u);

  const tampered = { ...signed, version: '9.9.9' } as PluginManifest;
  assert.equal(PluginSignature.verify(tampered).ok, false);

  const invalidKey = { ...signed, publisherPublicKey: 'ssh-ed25519 AAAA' } as PluginManifest;
  assert.equal(PluginSignature.verify(invalidKey).ok, false);

  assert.equal(PluginSignature.required({ ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE: '1' }), true);
  assert.equal(PluginSignature.required({}), false);
  KernelEnv.withSnapshot({ ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE: '1' }, () => {
    assert.equal(PluginSignature.required(), true);
  });
});

// ------------------------------ PluginProfileStore ------------------------------

test('PluginProfileStore：CRUD / 坏文件跳过 / id 白名单 / 浅合并', () => {
  const workspace = makeTempDir();
  const store = new PluginProfileStore(workspace);
  assert.deepEqual(store.list(), []);
  assert.equal(store.get('missing'), undefined);

  const id = store.save({
    name: 'My Coding',
    description: 'coding set',
    plugins: ['a', 'b'],
    config: { model: 'mock' },
  });
  assert.equal(id, 'my-coding');
  const stored = store.get(id);
  assert.deepEqual(stored, {
    name: 'My Coding',
    description: 'coding set',
    plugins: ['a', 'b'],
    config: { model: 'mock' },
  });
  assert.deepEqual(store.list(), [
    { id: 'my-coding', name: 'My Coding', description: 'coding set', pluginCount: 2 },
  ]);

  const file = join(workspace, '.attestkern', 'pluginProfiles', 'broken.json');
  writeFileSync(file, 'not-json', 'utf8');
  const wrongShape = join(workspace, '.attestkern', 'pluginProfiles', 'wrong.json');
  writeFileSync(wrongShape, JSON.stringify({ name: 'w', plugins: 'nope' }), 'utf8');
  const nonStrings = join(workspace, '.attestkern', 'pluginProfiles', 'mixed.json');
  writeFileSync(
    nonStrings,
    JSON.stringify({ name: 'mixed', plugins: ['ok', 7, null], config: 'bad' }),
    'utf8',
  );
  writeFileSync(join(workspace, '.attestkern', 'pluginProfiles', 'ignore.txt'), 'x', 'utf8');
  const listed = store.list();
  assert.deepEqual(listed.map((summary) => summary.id), ['mixed', 'my-coding']);
  assert.deepEqual(store.get('mixed')?.plugins, ['ok']);
  assert.equal(store.get('mixed')?.config, undefined);

  assert.equal(store.get('../escape'), undefined);
  assert.equal(store.delete('../escape'), false);
  assert.equal(store.delete('not-there'), false);
  assert.equal(store.delete('my-coding'), true);
  assert.equal(store.get('my-coding'), undefined);

  assert.throws(() => store.save({ name: '  ', plugins: [] }), /必须包含 name/u);
  assert.throws(
    () => store.save({ name: 'x', plugins: 'nope' as unknown as readonly string[] }),
    /必须包含 plugins/u,
  );
  assert.equal(PluginProfileStore.sanitizeProfileName('Hello World!'), 'hello-world');
  assert.equal(PluginProfileStore.sanitizeProfileName('!!!'), 'unnamed');
  assert.deepEqual(
    PluginProfileStore.mergeProfileConfig(
      { model: 'a', maxSteps: 1 },
      { name: 'p', plugins: [], config: { model: 'b' } },
    ),
    { model: 'b', maxSteps: 1 },
  );
  assert.deepEqual(
    PluginProfileStore.mergeProfileConfig({ model: 'a' }, { name: 'p', plugins: [] }),
    { model: 'a' },
  );
});

// ------------------------------ PluginLoader / applyProfile ------------------------------

interface FakeManager {
  readonly names: () => string[];
  readonly uninstall: (name: string) => Promise<void>;
  readonly register: (plugin: { meta?: { name?: string } }) => Promise<void>;
  readonly unloaded: string[];
  readonly registered: string[];
}

const managerOf = (initial: readonly string[]): FakeManager => {
  const names = [...initial];
  const unloaded: string[] = [];
  const registered: string[] = [];
  return {
    names: () => [...names],
    unloaded,
    registered,
    uninstall: async (name: string) => {
      unloaded.push(name);
      const index = names.indexOf(name);
      if (index >= 0) names.splice(index, 1);
    },
    register: async (plugin) => {
      const name = plugin.meta?.name ?? 'unknown';
      registered.push(name);
      names.push(name);
    },
  };
};

test('PluginLoader：import/清单容错/远程开关/安装扫描（only、去重、坏 entry、远程拒绝）', async () => {
  const dir = makeTempDir();
  const validEntry = join(dir, 'valid.mjs');
  writeFileSync(
    validEntry,
    'export default { meta: { name: "valid" }, apply: () => {} };\n',
    'utf8',
  );
  const loaded = await PluginLoader.importPlugin(validEntry);
  assert.equal(loaded.meta.name, 'valid');

  const invalidEntry = join(dir, 'invalid.mjs');
  writeFileSync(invalidEntry, 'export default {};\n', 'utf8');
  await assert.rejects(PluginLoader.importPlugin(invalidEntry), /默认导出无效/u);

  assert.deepEqual(PluginLoader.readManifest(join(dir, 'missing.json')), {});
  writeFileSync(join(dir, 'array.json'), '[1,2,3]', 'utf8');
  assert.deepEqual(PluginLoader.readManifest(join(dir, 'array.json')), {});
  writeFileSync(join(dir, 'good.json'), JSON.stringify({ name: 'x', entry: 'index.js' }), 'utf8');
  assert.deepEqual(PluginLoader.readManifest(join(dir, 'good.json')), {
    name: 'x',
    entry: 'index.js',
  });

  assert.deepEqual(PluginLoader.safeReaddir(join(dir, 'nope')), []);
  assert.equal(PluginLoader.remotePluginsAllowed({ ATTESTKERN_ALLOW_REMOTE_PLUGINS: '1' }), true);
  assert.equal(PluginLoader.remotePluginsAllowed({}), false);

  const pluginsDir = join(dir, 'plugins');
  writePlugin(pluginsDir, 'local-one', { source: 'local' });
  writePlugin(pluginsDir, 'local-two', { source: 'local' });
  writePlugin(pluginsDir, 'already', { source: 'local' });
  writePlugin(pluginsDir, 'remote-denied', { source: 'remote' });
  writePlugin(pluginsDir, 'bad-entry', { source: 'local', entry: '../escape.js' });
  mkdirSync(join(pluginsDir, 'no-manifest'), { recursive: true });

  const emptyManager = managerOf([]);
  const nothing = await PluginLoader.loadInstalledPlugins(
    emptyManager as never,
    join(dir, 'absent-dir'),
  );
  assert.deepEqual(nothing, []);

  const manager = managerOf(['already']);
  const errors: { name: string; error: unknown }[] = [];
  await KernelEnv.withSnapshot({}, async () => {
    await assert.rejects(
      PluginLoader.loadInstalledPlugins(manager as never, pluginsDir),
      /entry 非法/u,
    );
  });
  const loadedNames = await KernelEnv.withSnapshot({}, async () => {
    return await PluginLoader.loadInstalledPlugins(
      managerOf(['already']) as never,
      pluginsDir,
      (name, error) => errors.push({ name, error }),
      ['local-one', 'already', 'remote-denied'],
    );
  });
  assert.deepEqual(loadedNames, ['local-one']);
  assert.deepEqual(errors.map((item) => item.name), ['remote-denied']);

  const remoteManager = managerOf([]);
  await KernelEnv.withSnapshot({ ATTESTKERN_ALLOW_REMOTE_PLUGINS: '1' }, async () => {
    const names = await PluginLoader.loadInstalledPlugins(
      remoteManager as never,
      pluginsDir,
      () => undefined,
      ['remote-denied'],
    );
    assert.deepEqual(names, ['remote-denied']);
  });
  assert.equal(remoteManager.registered.length, 1);
});

test('PluginProfileStore.applyProfile：安装缺失 / 卸载非目标 / 加载缺省插件', async () => {
  const workspace = makeTempDir();
  const pluginsDir = join(workspace, 'plugins');
  const sources = join(workspace, 'sources');
  const registry = new PluginRegistry({
    pluginsDir, home: workspace, workspaceRoot: workspace, sources: [new LocalDirSource(sources)],
  });
  for (const name of ['keep', 'to-load', 'fresh']) {
    writePlugin(sources, name, { source: 'local' }, `export default { meta: { name: "${name}" }, apply() {} };`);
    if (name !== 'fresh') await registry.install(name);
  }
  const manager = new PluginManager(new Container());
  await manager.register({ meta: { name: 'already-loaded' }, apply: () => undefined });
  await registry.loader.load(manager, pluginsDir, { only: ['keep'], workspaceRoot: workspace, trustHome: workspace });
  const unloadedFromManager: string[] = [];
  const originalUninstall = manager.uninstall;
  const events: string[] = [];
  const profileStore = new PluginProfileStore(workspace);
  const result = await profileStore.applyProfile(
    manager,
    pluginsDir,
    registry,
    { name: 'p', plugins: ['keep', 'to-load'] },
    {
      onUnload: (name) => {
        unloadedFromManager.push(name);
        events.push(`unload:${name}`);
      },
      onLoad: (name) => events.push(`load:${name}`),
    },
  );
  assert.deepEqual(result.deactivated, ['already-loaded']);
  assert.deepEqual(result.installed, []);
  assert.deepEqual(result.activated, ['to-load']);
  assert.deepEqual(unloadedFromManager, ['already-loaded']);
  assert.ok(events.includes('load:to-load'));
  assert.equal(typeof originalUninstall, 'function');

  const missingManager = managerOf([]);
  const installCalls: string[] = [];
  await assert.rejects(
    profileStore.applyProfile(
      missingManager as never,
      pluginsDir,
      {
        install: async (name: string) => {
          installCalls.push(name);
          throw new Error('not-found');
        },
      } as never,
      { name: 'missing', plugins: ['ghost'] },
      { onError: () => events.push('install-error') },
    ),
    /无法解析：ghost/u,
  );
  assert.deepEqual(installCalls, ['ghost']);
  assert.ok(events.includes('install-error'));

  const installManager = new PluginManager(new Container());
  const installs = vi.spyOn(registry, 'install');
  const installedResult = await profileStore.applyProfile(
    installManager,
    pluginsDir,
    registry,
    { name: 'install', plugins: ['fresh'] },
    { onInstall: (name) => events.push(`install:${name}`) },
  );
  assert.deepEqual(installs.mock.calls.map(([name]) => name), ['fresh']);
  assert.deepEqual(installedResult.installed, ['fresh']);
  assert.deepEqual(installedResult.activated, ['fresh']);
  assert.ok(events.includes('install:fresh'));

  const emptyLoad = await profileStore.applyProfile(
    manager,
    pluginsDir,
    registry,
    { name: 'empty', plugins: ['keep'] },
  );
  assert.deepEqual(emptyLoad.activated, []);
  await installManager.disposeAll();
  await manager.disposeAll();
});

// ------------------------------ PluginRegistry ------------------------------

test('PluginRegistry：多源去重 / 排序 / list / search / get', async () => {
  const workspace = makeTempDir();
  const pluginsDir = join(workspace, 'plugins');
  writePlugin(pluginsDir, 'installed-a', { description: 'alpha tool' });
  writePlugin(pluginsDir, 'installed-b');

  const remoteDescriptor = (name: string): PluginDescriptor => ({
    manifest: manifestOf(name),
    installFrom: { kind: 'url', url: `https://example/${name}.ohg` },
    source: 'remote',
  });
  const sourceA = {
    kind: 'remote' as const,
    search: async () => [remoteDescriptor('dup'), remoteDescriptor('only-a')],
    get: async (name: string) => (name === 'dup' ? remoteDescriptor('dup') : undefined),
  };
  const sourceB = {
    kind: 'bundled' as const,
    search: async () => [remoteDescriptor('dup'), remoteDescriptor('only-b')],
    get: async (name: string) => (name === 'dup' ? remoteDescriptor('dup') : undefined),
  };
  const registry = new PluginRegistry({ pluginsDir, sources: [sourceA, sourceB], registryUrl: '' });
  assert.deepEqual((await registry.search()).map((descriptor) => descriptor.manifest.name), [
    'dup',
    'only-a',
    'only-b',
  ]);
  assert.equal((await registry.get('dup'))?.source, 'remote');
  assert.equal(await registry.get('nope'), undefined);
  assert.deepEqual((await registry.list()).map((manifest) => manifest.name), [
    'installed-a',
    'installed-b',
  ]);

  const empty = new PluginRegistry({ pluginsDir: join(workspace, 'missing'), registryUrl: '' });
  assert.deepEqual(await empty.list(), []);
  const bundledOnly = await empty.search();
  assert.equal(bundledOnly.length, 4);
  assert.ok(bundledOnly.some((descriptor) => descriptor.manifest.name === 'hello-tool'));
});

test('PluginRegistry：路径安装 / 清单改写 / ESM 标记 / URL 下载 / 名称与入口白名单', async () => {
  const workspace = makeTempDir();
  const pluginsDir = join(workspace, 'plugins');
  const sourceDir = join(workspace, 'source-plugin');
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, 'index.js'), 'export default {};\n', 'utf8');

  const descriptorOf = (
    manifest: PluginManifest,
    installFrom: PluginDescriptor['installFrom'],
    source: PluginDescriptor['source'],
  ): PluginDescriptor => ({ manifest, installFrom, source });
  const records: Record<string, PluginDescriptor> = {
    'path-plugin': descriptorOf(manifestOf('path-plugin', { source: 'local' }), { kind: 'path', path: sourceDir }, 'local'),
    'url-plugin': descriptorOf(manifestOf('url-plugin', { entry: 'lib/main.js' }), { kind: 'url', url: 'https://example/u.js' }, 'remote'),
  };
  const registry = new PluginRegistry({
    pluginsDir,
    registryUrl: '',
    // 信任记录写临时家目录（不污染真实 ~/.attestkern；R4/p02-2）。
    home: workspace,
    sources: [
      {
        kind: 'local',
        search: async () => Object.values(records),
        get: async (name: string) => records[name],
      },
    ],
    downloader: async (url: string) => Buffer.from(`downloaded ${url}`),
  });

  await registry.install('path-plugin');
  assert.equal(existsSync(join(pluginsDir, 'path-plugin', 'index.js')), true);
  assert.deepEqual(
    JSON.parse(readFileSync(join(pluginsDir, 'path-plugin', 'attestkern.plugin.json'), 'utf8')) as Record<string, unknown>,
    { name: 'path-plugin', version: '0.1.0', source: 'local' },
  );
  assert.equal(
    JSON.parse(readFileSync(join(pluginsDir, 'path-plugin', 'package.json'), 'utf8')).type,
    'module',
  );

  await registry.install('url-plugin');
  assert.equal(
    readFileSync(join(pluginsDir, 'url-plugin', 'lib', 'main.js'), 'utf8'),
    'downloaded https://example/u.js',
  );

  await assert.rejects(registry.install('ghost'), /未找到插件/u);

  const badName = new PluginRegistry({
    pluginsDir,
    registryUrl: '',
    sources: [
      {
        kind: 'local',
        search: async () => [],
        get: async () => descriptorOf(manifestOf('../evil'), { kind: 'path', path: sourceDir }, 'local'),
      },
    ],
  });
  await assert.rejects(badName.install('../evil'), /插件名非法/u);

  const missingSource = new PluginRegistry({
    pluginsDir,
    registryUrl: '',
    sources: [
      {
        kind: 'local',
        search: async () => [],
        get: async () => descriptorOf(manifestOf('missing-src'), { kind: 'path', path: join(workspace, 'nope') }, 'local'),
      },
    ],
  });
  await assert.rejects(missingSource.install('missing-src'), /源目录不存在/u);

  const badPermission = new PluginRegistry({
    pluginsDir,
    registryUrl: '',
    sources: [
      {
        kind: 'local',
        search: async () => [],
        get: async () =>
          descriptorOf(
            manifestOf('bad-perm', { permissions: ['root.all'] }),
            { kind: 'path', path: sourceDir },
            'local',
          ),
      },
    ],
  });
  await assert.rejects(badPermission.install('bad-perm'), /未知权限/u);
});

test('PluginRegistry：远程签名强制档 / remove / sanitizeName', async () => {
  const workspace = makeTempDir();
  const pluginsDir = join(workspace, 'plugins');
  const identity = keyPairOf();
  const signedManifest = manifestOf('remote-signed', { publisherPublicKey: identity.ssh } as unknown as Partial<PluginManifest>);
  const signature = identity.sign(CanonicalManifest.of(signedManifest as unknown as Record<string, unknown>));
  const signed: PluginManifest = { ...signedManifest, signatureEd25519: signature } as unknown as PluginManifest;

  const registryOfManifest = (manifest: PluginManifest, source: 'remote' | 'local'): PluginRegistry =>
    new PluginRegistry({
      pluginsDir,
      registryUrl: '',
      // 信任记录写临时家目录（不污染真实 ~/.attestkern；R4/p02-2）。
      home: workspace,
      downloader: async () => Buffer.from('export default {};'),
      sources: [
        {
          kind: source,
          search: async () => [],
          get: async () => ({
            manifest,
            installFrom: { kind: 'url', url: 'https://example/x.js' },
            source,
          }),
        },
      ],
    });

  const unsignedRemote = registryOfManifest(manifestOf('remote-unsigned'), 'remote');
  await KernelEnv.withSnapshot({}, async () => {
    await unsignedRemote.install('remote-unsigned');
  });
  assert.equal(existsSync(join(pluginsDir, 'remote-unsigned', 'index.js')), true);

  const requiredRegistry = registryOfManifest(manifestOf('remote-unsigned-2'), 'remote');
  await KernelEnv.withSnapshot({ ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE: '1' }, async () => {
    await assert.rejects(requiredRegistry.install('remote-unsigned-2'), /未带 Ed25519 签名/u);
  });

  const strict = KernelEnv.withSnapshot({ ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE: '1' }, () =>
    registryOfManifest(manifestOf('remote-strict'), 'remote'));
  await KernelEnv.withSnapshot({ ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE: '0' }, async () => {
    await assert.rejects(strict.install('remote-strict'), /未带 Ed25519 签名/u);
  });

  const signedRegistry = registryOfManifest(signed, 'remote');
  await KernelEnv.withSnapshot({ ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE: '1' }, async () => {
    await signedRegistry.install('remote-signed');
  });
  assert.equal(existsSync(join(pluginsDir, 'remote-signed', 'index.js')), true);

  await assert.rejects(registryOfManifest(signed, 'remote').remove('remote-signed', () => true), /当前已加载/u);
  await assert.rejects(registryOfManifest(signed, 'remote').remove('not-installed'), /未安装插件/u);
  await registryOfManifest(signed, 'remote').remove('remote-signed');
  assert.equal(existsSync(join(pluginsDir, 'remote-signed')), false);

  assert.equal(PluginRegistry.sanitizeName('good-name'), 'good-name');
  assert.equal(PluginRegistry.sanitizeName('../evil'), 'plugin');
  assert.equal(PluginRegistry.sanitizeName(''), 'plugin');
});

// ------------------------------ 来源实现 ------------------------------

test('LocalDirSource / BundledSource / FileRegistrySource / RemoteHttpSource', async () => {
  const workspace = makeTempDir();
  const pluginsDir = join(workspace, 'plugins');
  writePlugin(pluginsDir, 'alpha', { description: 'Alpha tool' });
  writePlugin(pluginsDir, 'beta');
  mkdirSync(join(pluginsDir, 'no-manifest'), { recursive: true });

  const local = new LocalDirSource(pluginsDir);
  assert.equal(local.kind, 'local');
  assert.deepEqual((await local.search()).map((descriptor) => descriptor.manifest.name), ['alpha', 'beta']);
  assert.deepEqual((await local.search('alpha')).map((descriptor) => descriptor.manifest.name), ['alpha']);
  assert.deepEqual((await local.search('nothing')), []);
  assert.equal((await local.get('beta'))?.manifest.name, 'beta');
  assert.equal(await local.get('missing'), undefined);

  const bundled = new BundledSource(
    [
      { name: 'bundled-local', version: '1', localPath: 'plugins/bundled-local' },
      { name: 'bundled-url', version: '1', downloadUrl: 'https://example/b.ohb' },
      { name: 'bundled-empty', version: '1' },
    ],
    workspace,
  );
  assert.equal(bundled.kind, 'bundled');
  assert.equal((await bundled.search()).length, 2);
  assert.equal((await bundled.search('bundled-url')).length, 1);
  assert.equal((await bundled.get('bundled-local'))?.installFrom.kind, 'path');
  assert.equal((await bundled.get('bundled-url'))?.installFrom.kind, 'url');
  assert.equal(await bundled.get('none'), undefined);

  const catalog = join(workspace, 'registry.json');
  writeFileSync(
    catalog,
    JSON.stringify({
      plugins: [
        { name: 'cat-local', version: '1', localPath: 'cat-local' },
        { name: 'cat-url', version: '1', downloadUrl: 'https://example/cat.ohb' },
        { name: 'cat-default', version: '1' },
        { name: 42 },
        null,
      ],
    }),
    'utf8',
  );
  const fileSource = new FileRegistrySource(catalog, workspace);
  assert.equal(fileSource.kind, 'remote');
  assert.deepEqual((await fileSource.search()).map((descriptor) => descriptor.manifest.name), [
    'cat-local',
    'cat-url',
    'cat-default',
  ]);
  assert.deepEqual((await fileSource.search('cat-url')).length, 1);
  assert.equal((await fileSource.get('cat-local'))?.installFrom.kind, 'path');
  assert.equal(await fileSource.get('missing'), undefined);

  const badCatalog = join(workspace, 'bad-registry.json');
  writeFileSync(badCatalog, '{"plugins":"nope"}', 'utf8');
  assert.deepEqual(await new FileRegistrySource(badCatalog).search(), []);
  writeFileSync(badCatalog, 'not-json', 'utf8');
  assert.deepEqual(await new FileRegistrySource(badCatalog).search(), []);
  assert.deepEqual(await new FileRegistrySource(join(workspace, 'absent.json')).search(), []);

  const remote = new RemoteHttpSource('https://example/index.json', async () => ({
    plugins: [
      { name: 'remote-a', version: '1', downloadUrl: 'https://example/a.ohb' },
      { name: 'remote-b', version: '1' },
      { name: 'bad' },
    ],
  }));
  assert.deepEqual((await remote.search()).map((descriptor) => descriptor.manifest.name), [
    'remote-a',
    'remote-b',
  ]);
  assert.equal((await remote.get('remote-b'))?.installFrom.kind, 'url');
  assert.deepEqual(await new RemoteHttpSource('x', async () => ({ plugins: 'nope' })).search(), []);
  assert.deepEqual(
    await new RemoteHttpSource('x', async () => {
      throw new Error('offline');
    }).search(),
    [],
  );
});

test('RegistrySourcesShared：清单容错读取 / 安全列目录 / 错误文本', () => {
  const dir = makeTempDir();
  const manifest = join(dir, 'm.json');
  writeFileSync(manifest, JSON.stringify({ name: 'x', version: '1' }), 'utf8');
  assert.deepEqual(RegistrySourcesShared.readManifest(manifest), { name: 'x', version: '1' });
  writeFileSync(join(dir, 'bad.json'), 'not-json', 'utf8');
  // R4/p05-5：坏清单逐条容错（返回空对象），不再让整个源抛错。
  assert.deepEqual(RegistrySourcesShared.readManifest(join(dir, 'bad.json')), {});
  assert.deepEqual(RegistrySourcesShared.safeReaddir(join(dir, 'missing')), []);
  assert.equal(RegistrySourcesShared.safeReaddir(dir).length, 2);
  assert.equal(RegistrySourcesShared.textOf(new Error('boom')), 'boom');
  assert.equal(RegistrySourcesShared.textOf('raw'), 'raw');
});

test('LocalDirSource 逐条容错：一个坏清单不影响其它条目 search/list/get（R4/p05-5）', async () => {
  const workspace = makeTempDir();
  const pluginsDir = join(workspace, 'plugins');
  writePlugin(pluginsDir, 'alpha');
  writePlugin(pluginsDir, 'omega');
  // 坏清单三态：坏 JSON、非对象 JSON、合法 JSON 但缺可用 name。
  mkdirSync(join(pluginsDir, 'broken-json'), { recursive: true });
  writeFileSync(join(pluginsDir, 'broken-json', 'attestkern.plugin.json'), '{oops', 'utf8');
  mkdirSync(join(pluginsDir, 'broken-shape'), { recursive: true });
  writeFileSync(join(pluginsDir, 'broken-shape', 'attestkern.plugin.json'), '[1,2,3]', 'utf8');
  mkdirSync(join(pluginsDir, 'broken-name'), { recursive: true });
  writeFileSync(join(pluginsDir, 'broken-name', 'attestkern.plugin.json'), '{"version":"1"}', 'utf8');

  const local = new LocalDirSource(pluginsDir);
  assert.deepEqual((await local.search()).map((descriptor) => descriptor.manifest.name), ['alpha', 'omega']);
  assert.deepEqual((await local.search('omega')).map((descriptor) => descriptor.manifest.name), ['omega']);
  // get 内部走全量扫描：坏邻居不得把整批打死。
  assert.equal((await local.get('alpha'))?.manifest.name, 'alpha');

  const registry = new PluginRegistry({ pluginsDir, registryUrl: '', sources: [local] });
  assert.deepEqual((await registry.list()).map((manifest) => manifest.name), ['alpha', 'omega']);
  assert.deepEqual((await registry.search()).map((descriptor) => descriptor.manifest.name), ['alpha', 'omega']);
  assert.equal((await registry.get('omega'))?.manifest.name, 'omega');
});

test('BundledSource：发布物缺失的条目降级为不可安装（带原因），install/pack 给可行动错误（R4/p05-4）', async () => {
  const workspace = makeTempDir();
  const missing = new BundledSource(
    [{ name: 'ghost-bundled', version: '1', localPath: 'examples/plugins/ghost-bundled' }],
    workspace,
  );
  const descriptor = await missing.get('ghost-bundled');
  assert.equal(descriptor?.available, false);
  assert.match(descriptor?.unavailableReason ?? '', /不存在/u);
  // 仍可见（search 不凭空消失），但安装必须给可行动原因而不是裸 ENOENT。
  assert.equal((await missing.search()).length, 1);
  const registry = new PluginRegistry({
    pluginsDir: join(workspace, 'plugins'),
    registryUrl: '',
    sources: [missing],
    home: workspace,
  });
  await assert.rejects(registry.install('ghost-bundled'), /不可安装[\s\S]*不存在/u);

  // 真实发布物（目录存在）不降级。
  const present = join(workspace, 'examples', 'plugins', 'hello-tool');
  mkdirSync(present, { recursive: true });
  writeFileSync(join(present, 'attestkern.plugin.json'), '{"name":"hello-tool","version":"1"}', 'utf8');
  const healthy = new BundledSource(
    [{ name: 'hello-tool', version: '1', localPath: 'examples/plugins/hello-tool' }],
    workspace,
  );
  const ok = await healthy.get('hello-tool');
  assert.notEqual(ok?.available, false, '目录存在时不得降级');
  assert.equal(ok?.unavailableReason, undefined);
});

// ------------------------------ WorkerSpawnSpecBuilder ------------------------------

test('WorkerSpawnSpecBuilder：权限参数 / 沙箱包装 / 最小环境', () => {
  const base = {
    entryPath: join(makeTempDir(), 'plugin.mjs'),
    pluginName: 'demo',
    workerEntry: join(makeTempDir(), 'worker.mjs'),
    session: 'session-1',
  };
  KernelEnv.withSnapshot({}, () => {
    const spec = new WorkerSpawnSpecBuilder().build(base);
    assert.equal(spec.bin, process.execPath);
    assert.deepEqual(spec.args, [
      '--permission',
      `--allow-fs-read=${join(base.entryPath, '..')}`,
      `--allow-fs-read=${base.workerEntry}`,
      base.workerEntry,
      '--plugin-worker',
    ]);
    assert.equal(spec.verbatim, false);
    assert.equal(spec.env['ATTESTKERN_PLUGIN_NAME'], 'demo');
    assert.equal(spec.env['ATTESTKERN_PLUGIN_WORKER_SESSION'], 'session-1');
    assert.equal(spec.env['ATTESTKERN_PLUGIN_ENTRY'], base.entryPath);
  });
  const restricted = KernelEnv.withSnapshot({}, () => new WorkerSpawnSpecBuilder());
  KernelEnv.withSnapshot({ ATTESTKERN_PLUGIN_WORKER_PERMISSION: '0' }, () => {
    assert.equal(restricted.build(base).args[0], '--permission');
    const spec = new WorkerSpawnSpecBuilder().build(base);
    assert.deepEqual(spec.args, [base.workerEntry, '--plugin-worker']);
  });

  const sandboxArgv = {
    wrapArgv: (argv: readonly string[]) => ({ bin: '/sandbox/bin', args: [...argv, 'extra'] }),
  };
  const wrappedArgv = new WorkerSpawnSpecBuilder().build({
    ...base,
    sandbox: sandboxArgv as never,
  });
  assert.equal(wrappedArgv.bin, '/sandbox/bin');
  assert.equal(wrappedArgv.args.at(-1), 'extra');
  assert.equal(wrappedArgv.verbatim, false);

  const sandboxCommand = {
    wrapCommand: (inner: string) => `sandbox-run ${inner}`,
  };
  const wrappedCommand = new WorkerSpawnSpecBuilder().build({
    ...base,
    sandbox: sandboxCommand as never,
  });
  assert.equal(wrappedCommand.verbatim, process.platform === 'win32');
  if (process.platform === 'win32') {
    assert.deepEqual(wrappedCommand.args.slice(0, 3), ['/d', '/s', '/c']);
  } else {
    assert.equal(wrappedCommand.bin, '/bin/sh');
    assert.deepEqual(wrappedCommand.args.slice(0, 1), ['-c']);
  }
});
