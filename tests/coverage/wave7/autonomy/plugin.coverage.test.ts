/**
 * wave7 补测 · 插件域（注册表 / 打包器 / 静态扫描 / 私有技能源）。
 *
 * 全部用临时目录 + 内存 descriptor 桩：不联网（远程下载经 `downloader` 注入）、不装依赖。
 * 只为钉住既有测试未覆盖的边缘：注册表文件源装配、安装时清单入口白名单、ESM 标记幂等、
 * 递归复制子目录、bundle.json 非法 JSON、`plugins/` 空条目、字符串转义扫描、读包失败降级。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expectTypeOf, vi } from 'vitest';

vi.mock('node:fs', async (importActual) => {
  const fs = await importActual<typeof import('node:fs')>();
  return {
    ...fs,
    statSync: (path: import('node:fs').PathLike, options?: import('node:fs').StatOptions) => {
      return fs.statSync(String(path).endsWith('vanished.ohb') ? `${String(path)}.missing` : path, options);
    },
  };
});

import { PluginRegistry } from '../../../../src/kernel/plugin/pluginRegistry.ts';
import { PluginBundler } from '../../../../src/kernel/plugin/pluginBundler.ts';
import { PrivateSkillSource } from '../../../../src/kernel/plugin/privateSkillSource.ts';
import { PackStaticScanner } from '../../../../src/kernel/plugin/packStaticScanner.ts';
import { BUNDLE_MANIFEST_ENTRY } from '../../../../src/kernel/plugin/bundleCodec.ts';
import { Zip } from '../../../../src/kernel/plugin/zip.ts';
import type { PluginDescriptor, PluginManifest } from '../../../../src/kernel/plugin/manifest.ts';
import type { RegistrySource } from '../../../../src/kernel/plugin/registrySourcesShared.ts';

const roots: string[] = [];

/** 独立临时根（`attestkern-cov-y-` 前缀）。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** 清单。 */
const manifestOf = (name: string, extra: Record<string, unknown> = {}): PluginManifest =>
  ({ name, version: '0.1.0', ...extra }) as unknown as PluginManifest;

/** descriptor 桩。 */
const descriptorOf = (
  manifest: PluginManifest,
  installFrom: PluginDescriptor['installFrom'],
  source: PluginDescriptor['source'] = 'local',
): PluginDescriptor => ({ manifest, installFrom, source });

/** 只有一个源的内存注册表。 */
const registryWith = (descriptor: PluginDescriptor | undefined, extra: Record<string, unknown> = {}): PluginRegistry => {
  const source = {
    name: 'stub',
    search: async () => (descriptor === undefined ? [] : [descriptor]),
    get: async (name: string) => (descriptor !== undefined && descriptor.manifest.name === name ? descriptor : undefined),
  } as unknown as RegistrySource;
  return new PluginRegistry({
    pluginsDir: join(tmpdir(), 'attestkern-unused-plugins'),
    sources: [source],
    // 信任记录写临时家目录（不污染真实 ~/.attestkern；R4/p02-2）。
    home: rootOf(),
    ...extra,
  });
};

/** 写一个插件源目录（可带子目录与 package.json）。 */
const pluginDirOf = (root: string, name: string, extraFiles: Readonly<Record<string, string>> = {}): string => {
  const dir = join(root, 'src', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'attestkern.plugin.json'), JSON.stringify(manifestOf(name)), 'utf8');
  writeFileSync(join(dir, 'index.js'), 'export default {};\n', 'utf8');
  for (const [relative, content] of Object.entries(extraFiles)) {
    const target = join(dir, relative);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  return dir;
};

test('PluginRegistry：带 registryFile 时装配文件源；安装按目录递归复制并补 ESM 标记', async () => {
  const root = rootOf();
  const pluginsDir = join(root, 'plugins');
  const registryFile = join(root, 'registry.json');
  writeFileSync(registryFile, JSON.stringify({ plugins: [] }), 'utf8');
  const source = pluginDirOf(root, 'with-sub', { 'lib/nested.js': 'export default 1;\n', 'package.json': '{"type":"commonjs"}' });
  const descriptor = descriptorOf(manifestOf('with-sub'), { kind: 'path', path: source });
  const registry = new PluginRegistry({
    pluginsDir,
    registryFile,
    // 信任记录写临时家目录（不污染真实 ~/.attestkern；R4/p02-2）。
    home: root,
    sources: [
      {
        name: 'stub',
        search: async () => [descriptor],
        get: async () => descriptor,
      } as unknown as RegistrySource,
    ],
  });
  const installed = await registry.install('with-sub');
  assert.equal(installed.name, 'with-sub');
  assert.equal(readFileSync(join(pluginsDir, 'with-sub', 'lib', 'nested.js'), 'utf8'), 'export default 1;\n');
  assert.equal(
    readFileSync(join(pluginsDir, 'with-sub', 'package.json'), 'utf8'),
    '{"type":"commonjs"}',
    '源目录自带 package.json 时不得覆盖',
  );
});

test('PluginRegistry：仅传 registryFile（不传 sources）时装配文件源', () => {
  const root = rootOf();
  const registryFile = join(root, 'registry.json');
  writeFileSync(registryFile, JSON.stringify({ plugins: [] }), 'utf8');
  const registry = new PluginRegistry({ pluginsDir: join(root, 'plugins'), registryFile });
  assert.equal(registry.options.registryFile, registryFile);
});

test('PluginRegistry：无 package.json 的安装目录补 {"type":"module"}；remove 拒绝已加载', async () => {
  const root = rootOf();
  const pluginsDir = join(root, 'plugins');
  const source = pluginDirOf(root, 'plain');
  const descriptor = descriptorOf(manifestOf('plain'), { kind: 'path', path: source });
  const registry = registryWith(descriptor, { pluginsDir });
  await registry.install('plain');
  assert.deepEqual(JSON.parse(readFileSync(join(pluginsDir, 'plain', 'package.json'), 'utf8')) as unknown, {
    type: 'module',
  });
  assert.deepEqual((await registry.list()).map((entry) => entry.name), ['plain']);
  await assert.rejects(() => registry.remove('plain', () => true), /已加载/u);
  await registry.remove('plain');
});

test('PluginRegistry：远程安装走注入下载器；入口绝对路径 / .. 段一律拒绝', async () => {
  const root = rootOf();
  const pluginsDir = join(root, 'plugins');
  let entry: unknown = 'index.js';
  const downloaded: string[] = [];
  const source = {
    name: 'stub',
    search: async () => [],
    get: async () =>
      descriptorOf(manifestOf('remote-one', { entry }), { kind: 'url', url: 'https://example/x.js' }, 'remote'),
  } as unknown as RegistrySource;
  const registry = new PluginRegistry({
    pluginsDir,
    // 信任记录写临时家目录（不污染真实 ~/.attestkern；R4/p02-2）。
    home: root,
    sources: [source],
    downloader: async (url) => {
      downloaded.push(url);
      return Buffer.from('export default {};');
    },
  });
  await registry.install('remote-one');
  assert.deepEqual(downloaded, ['https://example/x.js']);
  assert.equal(readFileSync(join(pluginsDir, 'remote-one', 'index.js'), 'utf8'), 'export default {};');

  entry = '/etc/passwd';
  await assert.rejects(() => registry.install('remote-one'), /入口非法/u);
  entry = 'lib/../evil.js';
  await assert.rejects(() => registry.install('remote-one'), /入口非法/u);
  entry = '';
  await assert.rejects(() => registry.install('remote-one'), /入口非法/u);
});

test('PluginBundler：源目录递归打包子目录；bundle.json 非 JSON 与 plugins/ 空条目', async () => {
  const root = rootOf();
  const pluginDir = pluginDirOf(root, 'nested-bundle', { 'assets/data.txt': 'payload' });
  const packed = await PluginBundler.packBundle({
    workspaceDir: root,
    profile: { name: 'nested', plugins: ['nested-bundle'] },
    registry: registryWith(descriptorOf(manifestOf('nested-bundle'), { kind: 'path', path: pluginDir })),
    pluginsDir: join(root, 'plugins'),
  });
  const entries = Zip.unzip(readFileSync(packed.path));
  assert.ok(entries.some((entry) => entry.name === 'plugins/nested-bundle/assets/data.txt'));

  const badJson = join(root, 'bad-json.ohb');
  writeFileSync(
    badJson,
    Zip.zipStore([{ name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from('not-json') }]),
  );
  await assert.rejects(
    () => PluginBundler.unpackBundle({ zipPath: badJson, pluginsDir: join(root, 'out1'), workspaceDir: root }),
    /bundle\.json 不是合法 JSON/u,
  );

  const emptyRest = join(root, 'empty-rest.ohb');
  writeFileSync(
    emptyRest,
    Zip.zipStore([
      // 2026-12-12 CR4：`patches` 现在由形状守卫强制（缺失即拒，避免「补丁层是否为空」无法确认）。
      {
        name: BUNDLE_MANIFEST_ENTRY,
        data: Buffer.from(JSON.stringify({ name: 'e', version: '1', plugins: [], patches: [] })),
      },
      { name: 'plugins/', data: Buffer.alloc(0) },
    ]),
  );
  const unpacked = await PluginBundler.unpackBundle({
    zipPath: emptyRest,
    pluginsDir: join(root, 'out2'),
    workspaceDir: root,
  });
  assert.deepEqual(unpacked.installed, []);
});

test('PackStaticScanner：字符串内的反斜杠转义（含行尾孤立反斜杠）走专用分支', () => {
  const text = ['const a = "x\\\\y";', 'const b = "end\\'].join('\n');
  const report = PackStaticScanner.scan(new Map([['escape.js', text]]));
  assert.equal(report.scannedFiles, 1);
  expectTypeOf(PackStaticScanner).not.toExtend<new () => object>();
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.capabilities, []);
  assert.equal(report.hasCritical, false);
});

test('PrivateSkillSource：读包时 stat 失败降级为 read-failed（不抛出）', () => {
  const root = rootOf();
  const sourceDir = join(root, 'source');
  mkdirSync(sourceDir, { recursive: true });
  const source = new PrivateSkillSource({
    sourceDir,
    trustedPublicKeys: [],
    strict: false,
    install: async () => undefined,
  });
  writeFileSync(join(sourceDir, 'vanished.ohb'), '');
  const [refused] = source.list();
  assert.ok(refused !== undefined);
  assert.equal(refused.accepted, false);
  assert.equal(refused.code, 'read-failed');
});
