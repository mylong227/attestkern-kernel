import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';
import { API_VERSION } from '../../src/contracts/version.ts';
import { pluginConfigValidator } from '../../src/kernel/config/pluginConfigValidator.ts';
import { Manifest } from '../../src/kernel/plugin/manifest.ts';
import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';
import { PluginProfileStore } from '../../src/kernel/plugin/pluginProfileStore.ts';
import { PluginReleaseStore } from '../../src/kernel/plugin/pluginReleaseStore.ts';
import { PluginUpgradeFixture } from '../fixtures/pluginUpgradeFixture.ts';

let f: PluginUpgradeFixture;
beforeEach(() => { f = new PluginUpgradeFixture(); });
afterEach(async () => { await f.dispose(); });

test('R45 同一 home 两处安装同名同内容的插件，各自重启、升级和卸载', async () => {
  await f.start();
  const workspaceRoot = join(f.root, 'second');
  const pluginsDir = join(workspaceRoot, '.attestkern', 'plugins');
  const second = new PluginRegistry({ ...f.registry.options, workspaceRoot, pluginsDir }, f.loader);
  const other = new PluginReleaseStore(second.options);
  await second.install('demo');
  const a = f.store.current('demo')!;
  const b = other.current('demo')!;
  assert.notEqual(a.id, b.id);
  assert.equal(a.artifact, b.artifact);
  const preview = await second.previewUpgrade('demo', f.createManager());
  await assert.rejects(second.previewUpgrade('demo', f.manager), /实例/u);
  await assert.rejects(second.upgrade('demo', f.manager, f.approve(preview)), /实例/u);
  assert.equal(f.manager.isStarted('demo'), true);
  assert.equal(other.current('demo')?.id, b.id);
  const text = readFileSync(join(other.directory('demo'), 'attestkern.plugin.json'), 'utf8');
  assert.equal(other.trust.decide('demo', text).releaseId, b.id);
  await f.manager.disposeAll();
  const manager = f.createManager();
  assert.deepEqual(await f.load(manager), ['demo']);
  f.write({ version: '2' });
  await f.registry.upgrade('demo', manager, f.approve(await f.preview(manager)));
  await manager.disposeAll();
  const next = f.createManager();
  assert.deepEqual(await f.loader.load(next, pluginsDir, { workspaceRoot, trustHome: f.home }), ['demo']);
  assert.equal(f.tools.list()[0]?.description, '1');
  await next.disposeAll();
  await second.remove('demo');
  assert.equal(other.trust.decide('demo', text).code, 'record-missing');
  assert.deepEqual(await f.load(), ['demo']);
  assert.equal(f.tools.list()[0]?.description, '2');
});

test('R45 自定义共用目录不能从另一数据根装载、删除或处理待恢复日志', async () => {
  await f.start();
  await f.manager.disposeAll();
  const workspaceRoot = join(f.root, 'other');
  const other = new PluginRegistry({ ...f.registry.options, workspaceRoot });
  const load = () => f.loader.load(f.manager, f.pluginsDir, { workspaceRoot, trustHome: f.home });
  await assert.rejects(load(), /隔离/u);
  await assert.rejects(other.remove('demo'), /隔离/u);
  const release = f.store.current('demo')!;
  const snapshot = f.store.artifacts.digest(f.store.artifacts.data(f.data));
  f.store.save({
    name: 'demo', previous: release, next: { ...release, id: 'b'.repeat(36) },
    hadData: true, stage: 'migration', dataSnapshot: snapshot, migratedSnapshot: snapshot,
  });
  await assert.rejects(load(), /隔离/u);
  assert.deepEqual(f.store.pending(), ['demo']);
  assert.deepEqual(f.workers, []);
  assert.equal(f.imports.length, 1);
  assert.deepEqual(await f.load(), ['demo']);
});

test('R45 首装与写锁互斥，信任写入失败的目录不得扫描，重启后能撤销并重试', async () => {
  f.write();
  const writer = await f.store.lease('demo', 'write');
  try {
    await assert.rejects(f.registry.install('demo'), /其他实例/u);
  } finally {
    writer.release();
  }
  mkdirSync(f.store.trust.path);
  await assert.rejects(f.registry.install('demo'), /信任记录损坏/u);
  assert.equal(existsSync(f.store.directory('demo')), false);
  assert.deepEqual(f.store.pending(), ['demo']);
  await assert.rejects(f.registry.install('demo'), /待恢复/u);
  rmSync(f.store.trust.path, { recursive: true });
  assert.deepEqual(await f.load(), []);
  assert.deepEqual(f.store.pending(), []);
  await f.registry.install('demo');
  const record = join(dirname(f.store.trust.path), 'plugin-releases', f.store.scope, 'demo');
  writeFileSync(join(record, 'install.json'), readFileSync(join(record, 'current.json')));
  assert.deepEqual(await f.load(), ['demo']);
  assert.deepEqual(f.store.pending(), []);
  assert.equal(f.imports.length, 1);
});

test('R45 声明错误、未授权目录和缺失入口都在导入之前拒绝', async () => {
  await f.start();
  const profile = new PluginProfileStore(f.workspaceRoot);
  const registry = new PluginRegistry({ ...f.options, bundledPlugins: [], registryUrl: '' }, f.loader);
  const target = { name: 'batch', plugins: ['other'] };
  const source = join(f.pluginsDir, 'forged');
  mkdirSync(source);
  writeFileSync(join(source, 'attestkern.plugin.json'), '{"name":"other","version":"1","source":"local"}');
  writeFileSync(join(source, 'index.js'), 'throw new Error("unapproved");');
  await assert.rejects(profile.applyProfile(f.manager, f.pluginsDir, registry, target), /无法解析/u);
  renameSync(source, join(f.pluginsDir, 'other'));
  await assert.rejects(profile.applyProfile(f.manager, f.pluginsDir, registry, target), /无法解析/u);
  f.write({ entry: 'missing.js' });
  await assert.rejects(f.preview(), /入口文件缺失/u);
  const path = join(f.source, 'demo', 'attestkern.plugin.json');
  for (const fragment of [
    { signatureEd25519: true }, { signatureEd25519: '' }, { migration: { from: '1', rename: [] } },
    { dataVersion: '2', migration: { from: '1', rename: { old: 'new' }, remove: ['new'] } },
    { migration: { from: '1', rename: { old: 'new' } } },
    { dataVersion: '2', migration: { from: '1', rename: { '../key': 'new' } } },
  ]) {
    writeFileSync(path, JSON.stringify({ name: 'demo', version: '2', ...fragment }));
    await assert.rejects(f.preview(), /验签|迁移/u);
  }
  assert.equal(f.manager.isStarted('demo'), true);
  assert.equal(f.imports.length, 1);
  assert.deepEqual(f.workers, []);
});

test('R45 组合检查现有授权及多项静态冲突，不停机、不自动批准', async () => {
  await f.start();
  const profile = new PluginProfileStore(f.workspaceRoot);
  const target = { name: 'combined', plugins: ['demo'] };
  const strict = new PluginRegistry({ ...f.registry.options, requireCompatibility: true }, f.loader);
  assert.equal(pluginConfigValidator.validate({ plugin: { requireCompatibility: true } }), undefined);
  await assert.rejects(profile.applyProfile(f.manager, f.pluginsDir, strict, target), /无法解析/u);
  const record = readFileSync(f.store.trust.path);
  assert.ok(f.store.trust.revoke('demo'));
  await assert.rejects(profile.applyProfile(f.manager, f.pluginsDir, f.registry, target), /无法解析/u);
  writeFileSync(f.store.trust.path, record);
  const contributions = { tools: ['common'], rpc: ['message.read'] };
  for (const name of ['one', 'two']) f.write({ name, contributions });
  await assert.rejects(profile.applyProfile(f.manager, f.pluginsDir, f.registry, {
    ...target, plugins: ['one', 'two'],
  }), /无法解析：two/u);
  assert.equal(f.manager.isStarted('demo'), true);
  assert.equal(f.imports.length, 1);
  assert.equal(existsSync(f.store.directory('one')), false);
});

test('R45 严格模式回退旧版时仍要求宿主与 API 兼容，无法恢复明确报告', async () => {
  await f.start();
  const strict = new PluginRegistry({ ...f.registry.options, requireCompatibility: true }, f.loader);
  const compatibility = { hostVersion: Manifest.HOST_VERSION, apiVersion: API_VERSION };
  f.write({ version: '2', compatibility }, 'healthCheck() { return false; }');
  const approval = f.approve(await strict.previewUpgrade('demo', f.manager));
  await assert.rejects(strict.upgrade('demo', f.manager, approval), /恢复未完成/u);
  assert.equal(f.manager.isStarted('demo'), false);
  assert.equal(f.imports.length, 2);
  assert.equal(f.store.current('demo')?.version, '1');
});

test('R45 已启动的外部同名实例不能代替新安装的受管代次', async () => {
  f.write();
  writeFileSync(join(f.source, 'demo', 'package.json'), '{"type":"module"}');
  await f.registry.install('demo');
  await f.manager.register({ meta: { name: 'demo' }, apply() {} });
  await assert.rejects(new PluginProfileStore(f.workspaceRoot).applyProfile(
    f.manager, f.pluginsDir, f.registry, { name: 'replace', plugins: ['demo'] },
  ), /无法解析/u);
  assert.equal(f.manager.isStarted('demo'), true);
  assert.deepEqual(f.imports, []);
});

test('R45 组合遇到其他安装者先完成，预检失败不能误删这一代', async () => {
  f.write();
  const registry = new PluginRegistry({
    ...f.options,
    sources: [{
      kind: 'local', search: async () => [],
      get: async name => {
        if (name === 'missing') return undefined;
        await f.registry.install(name);
        return f.registry.get(name);
      },
    }],
  }, f.loader);
  const installs: string[] = [];
  await assert.rejects(new PluginProfileStore(f.workspaceRoot).applyProfile(
    f.manager, f.pluginsDir, registry, { name: 'race', plugins: ['demo', 'missing'] },
    { onInstall: name => installs.push(name) },
  ), /无法解析：missing/u);
  assert.deepEqual(installs, []);
  assert.deepEqual(await f.load(), ['demo']);
});

test('R45 入口文件已丢失时不能创建 Worker，完整声明必须全部兑现', async () => {
  mkdirSync(f.store.directory('missing'), { recursive: true });
  writeFileSync(join(f.store.directory('missing'), 'attestkern.plugin.json'), '{"name":"missing","version":"1"}');
  await assert.rejects(f.load(), /入口文件缺失/u);
  assert.deepEqual(f.workers, []);
  rmSync(f.store.directory('missing'), { recursive: true });
  f.write({ contributions: { tools: ['demo_tool'], rpc: ['not.provided'] } });
  await f.registry.install('demo');
  await assert.rejects(f.load(), /插件贡献与声明不一致/u);
  assert.deepEqual(f.tools.list(), []);
  assert.deepEqual(f.manager.names(), []);
});

test('R45 无法读取的裸清单不能沿用旧信任提升到宿主进程', async () => {
  const dir = f.store.directory('legacy');
  mkdirSync(join(dir, 'attestkern.plugin.json'), { recursive: true });
  writeFileSync(join(dir, 'index.js'), 'throw new Error("host-import-forbidden")');
  assert.deepEqual(await f.load(), ['legacy']);
  assert.deepEqual(f.imports, []);
  assert.deepEqual(f.workers, ['legacy']);
});
