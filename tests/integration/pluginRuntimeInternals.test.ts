/** 内部集成测试：固定插件包读取、私有源拒绝与装载行为（旧公开入口已退役）。 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';
import { BUNDLE_MANIFEST_ENTRY, BundleCodec, type BundleReadResult } from '../../src/kernel/plugin/bundleCodec.ts';
import { Container } from '../../src/kernel/composition/container.ts';
import { PluginRegistry, LocalDirSource } from '../../src/kernel/plugin/pluginRegistry.ts';
import { PluginLoader } from '../../src/kernel/plugin/pluginLoader.ts';
import { PluginManager } from '../../src/kernel/plugin/pluginManager.ts';
import { PrivateSkillSource } from '../../src/kernel/plugin/privateSkillSource.ts';
import { RegistrySourcesShared } from '../../src/kernel/plugin/registrySourcesShared.ts';

// 独立 ZIP_STORED 样本由 Python zipfile 生成，避免读写两端共用内核实现。
// 依次为原始中文清单、仅 index.js、非法 JSON “{” 和将在数据区截断的空对象。
const bundles = [
  'UEsDBBQAAAAAAAAAIVyPk8kxJQAAACUAAAALAAAAYnVuZGxlLmpzb257ICJuYW1lIjogIuekuuS+iyIsICJ2ZXJzaW9uIjogIjEiIH0KUEsBAhQAFAAAAAAAAAAhXI+TyTElAAAAJQAAAAsAAAAAAAAAAAAAAIABAAAAAGJ1bmRsZS5qc29uUEsFBgAAAAABAAEAOQAAAE4AAAAAAA==',
  'UEsDBBQAAAAAAAAAIVyDFtyMAQAAAAEAAAAIAAAAaW5kZXguanN4UEsBAhQAFAAAAAAAAAAhXIMW3IwBAAAAAQAAAAgAAAAAAAAAAAAAAIABAAAAAGluZGV4LmpzUEsFBgAAAAABAAEANgAAACcAAAAAAA==',
  'UEsDBBQAAAAAAAAAIVw5R9UVAQAAAAEAAAALAAAAYnVuZGxlLmpzb257UEsBAhQAFAAAAAAAAAAhXDlH1RUBAAAAAQAAAAsAAAAAAAAAAAAAAIABAAAAAGJ1bmRsZS5qc29uUEsFBgAAAAABAAEAOQAAACoAAAAAAA==',
  'UEsDBBQAAAAAAAAAIVxDv6ajAgAAAAIAAAALAAAAYnVuZGxlLmpzb257fVBLAQIUABQAAAAAAAAAIVxDv6ajAgAAAAIAAAALAAAAAAAAAAAAAACAAQAAAABidW5kbGUuanNvblBLBQYAAAAAAQABADkAAAArAAAAAAA=',
].map(value => Buffer.from(value, 'base64'));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'attestkern-plugin-runtime-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('读包方法可独立传递，保留同步返回值和原始清单文本', () => {
  const { readFiles, readManifestJson } = BundleCodec;
  const path = join(dir, 'demo.ohb');
  const text = '{ "name": "示例", "version": "1" }\n';
  assert.equal(BUNDLE_MANIFEST_ENTRY, 'bundle.json');
  writeFileSync(path, bundles[0]!);
  const result: BundleReadResult = readFiles(path);
  assert.deepEqual(result, { ok: true, files: new Map([['bundle.json', text]]) });
  assert.deepEqual(readManifestJson(path), { ok: true, json: { name: '示例', version: '1' } });
  const missing = readManifestJson(join(dir, 'missing.ohb'));
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /^无法读取包文件/u);
});

test('损坏、缺清单和非法 JSON 均拒绝，宽松私有源也不会安装', async () => {
  const invalid = [
    ['a.ohb', Buffer.alloc(0), /未解析到任何条目/u],
    ['b.ohb', bundles[1]!, /缺 bundle\.json/u],
    ['c.ohb', bundles[2]!, /不是合法 JSON/u],
    ['d.ohb', bundles[3]!.subarray(0, 41), /长度越界/u],
  ] as const;
  for (const [name, bytes, reason] of invalid) {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    const manifest = BundleCodec.readManifestJson(path);
    assert.equal(manifest.ok, false);
    assert.match(manifest.reason, reason);
  }
  const source = new PrivateSkillSource({
    sourceDir: dir, trustedPublicKeys: [], strict: false,
    observer: () => undefined,
    install: async () => assert.fail('拒绝的包不得进入安装回调'),
  });
  const report = await source.sync();
  assert.deepEqual(report.installed, []);
  assert.deepEqual(report.refused, invalid.map(([name]) => name));
  assert.deepEqual(report.entries.map((item) => item.code), invalid.map(() => 'manifest-missing'));
});

test('装载器和注册源共享清单容错语义，保留原文并按白名单装载', async () => {
  const manager = new PluginManager(new Container());
  const { loadInstalledPlugins, readManifest } = PluginLoader;
  const { safeReaddir, readManifestText, parseManifest } = RegistrySourcesShared;
  const missing = join(dir, 'missing');
  assert.deepEqual(safeReaddir(missing), []);
  assert.deepEqual(await loadInstalledPlugins(manager, missing), []);
  assert.equal(readManifestText(missing), undefined);
  assert.deepEqual(readManifest(missing), {});
  const plugin = join(dir, 'demo');
  mkdirSync(plugin);
  const file = join(plugin, 'attestkern.plugin.json');
  const raw = '{ "name": "demo", "version": "1", "source": "local", "entry": "index.mjs" }\n';
  writeFileSync(file, raw);
  writeFileSync(join(plugin, 'index.mjs'), 'export default { meta: { name: "demo" }, apply() {} };');
  assert.equal(readManifestText(file), raw);
  assert.deepEqual(readManifest(file), parseManifest(raw));
  assert.deepEqual(RegistrySourcesShared.readManifest(file), readManifest(file));
  const pluginsDir = join(dir, 'installed');
  const registry = new PluginRegistry({ pluginsDir, home: dir, workspaceRoot: dir, sources: [new LocalDirSource(dir)] });
  await registry.install('demo');
  const load = (only?: string[]) => loadInstalledPlugins(manager, pluginsDir, undefined, only, dir, dir);
  assert.deepEqual(await load([]), []);
  assert.deepEqual(await load(['demo']), ['demo']);
  assert.deepEqual(await load(), []);
  await manager.disposeAll();
});
