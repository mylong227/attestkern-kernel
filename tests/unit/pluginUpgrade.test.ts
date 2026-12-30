import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';
import { API_VERSION } from '../../src/contracts/version.ts';
import { Manifest } from '../../src/kernel/plugin/manifest.ts';
import { PermissionGate } from '../../src/kernel/plugin/permissionGate.ts';
import { PluginProfileStore } from '../../src/kernel/plugin/pluginProfileStore.ts';
import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';
import { PluginUpgradeFixture } from '../fixtures/pluginUpgradeFixture.ts';

let f: PluginUpgradeFixture;
beforeEach(() => { f = new PluginUpgradeFixture(); });
afterEach(async () => { await f.dispose(); });

test('R45-1 新增权限独立批准，过期、拒绝、策略变化、未知权限、不兼容、候选被替换都不导入', async () => {
  await f.start({ permissions: ['fs.read', 'store.read'] });
  const next = { version: '2', permissions: ['fs.read', 'rpc.register'] };
  f.write(next);
  const preview = await f.preview();
  assert.deepEqual(preview.permissions, {
    added: ['rpc.register'], retained: ['fs.read'], removed: ['store.read'], denied: [], unknown: [],
  });
  assert.equal(preview.compatibility, 'legacy');
  const approved = f.approve(preview);
  await assert.rejects(f.registry.upgrade('demo', f.manager, { ...approved, approvedPermissions: [] }), /新增权限/u);
  await assert.rejects(f.registry.upgrade('demo', f.manager, { ...approved, expiresAt: 1 }), /批准失效/u);
  const changed = new PluginRegistry({ ...f.registry.options, policyRef: 'new-policy' }, f.loader);
  await assert.rejects(changed.upgrade('demo', f.manager, approved), /批准失效/u);
  const strict = new PluginRegistry({ ...f.registry.options, requireCompatibility: true }, f.loader);
  await assert.rejects(strict.upgrade('demo', f.manager, approved), /不兼容/u);
  f.write({ ...next, compatibility: { hostVersion: 'future', apiVersion: API_VERSION } });
  await assert.rejects(f.registry.upgrade('demo', f.manager, approved), /不兼容/u);
  f.write({ ...next, permissions: ['unknown'] });
  assert.deepEqual((await f.preview()).permissions.unknown, ['unknown']);
  await assert.rejects(f.registry.upgrade('demo', f.manager, approved), /未知权限/u);
  f.write(next, 'healthCheck() { return true; }');
  await assert.rejects(f.registry.upgrade('demo', f.manager, approved), /批准失效/u);
  await assert.rejects(f.registry.install('demo', f.manager), /预览/u);
  f.origin = 'remote';
  const remote = await f.preview();
  assert.equal(remote.runtime.backend, 'worker');
  await assert.rejects(f.registry.upgrade('demo', f.manager, f.approve(remote)), /后端不可用/u);
  assert.equal(f.imports.length, 1);
  assert.deepEqual(f.workers, []);
  assert.equal(f.manager.isStarted('demo'), true);
});

test('R45-2 同名同版改代码必须重新确认，篡改活动文件不能直接装载', async () => {
  await f.start();
  await f.registry.install('demo');
  const same = await f.preview();
  f.write({}, 'healthCheck() { return true; }');
  const revised = await f.preview();
  assert.equal(revised.candidate.version, same.candidate.version);
  assert.notEqual(revised.candidate.artifact, same.candidate.artifact);
  await assert.rejects(f.registry.upgrade('demo', f.manager, f.approve(same)), /批准失效/u);
  await f.registry.upgrade('demo', f.manager, f.approve(revised));
  assert.equal(f.imports.length, 2);
  assert.notEqual(f.imports[0], f.imports[1]);
  await f.manager.disposeAll();
  writeFileSync(join(f.pluginsDir, 'demo', 'index.js'), 'throw Error("not approved");');
  await assert.rejects(f.load(), /证据冲突/u);
  assert.equal(f.imports.length, 2);
});

test('R45-6 完整切换和重启后代码、工具、RPC、批准、来源、受管数据均指向新版', async () => {
  await f.start({ dataVersion: 'v1' });
  writeFileSync(join(f.data, 'discard.json'), 'null');
  f.write({
    version: '2', dataVersion: 'v2', permissions: ['rpc.register'],
    migration: { from: 'v1', rename: { old: 'new' }, remove: ['discard'] },
    compatibility: { hostVersion: Manifest.HOST_VERSION, apiVersion: API_VERSION },
    contributions: { tools: ['demo_tool'], rpc: ['demo.read'] },
  });
  const preview = await f.preview();
  assert.equal(preview.data.recovery, 'backup');
  assert.equal(preview.compatibility, 'compatible');
  await f.registry.upgrade('demo', f.manager, f.approve(preview));
  await assert.rejects(f.registry.upgrade('demo', f.manager, f.approve(preview)), /批准失效/u);
  for (let iteration = 0; iteration < 2; iteration++) {
    assert.equal(await f.manager.rpcHandlerOf('demo.read')?.({}), '2');
    assert.deepEqual(f.tools.list().map((item) => item.description), ['2']);
    assert.equal(f.store.current('demo')?.dataVersion, 'v2');
    assert.equal(f.store.current('demo')?.approvalDigest, preview.digest);
    assert.equal(f.store.current('demo')?.source, 'local');
    assert.deepEqual(f.manager.inspect('demo').permissions, ['rpc.register']);
    assert.equal(existsSync(join(f.data, 'discard.json')), false);
    assert.equal(readFileSync(join(f.data, 'new.json'), 'utf8'), '{"visits":3}');
    await f.manager.disposeAll();
    assert.deepEqual(f.manager.rpcMethods(), []);
    assert.deepEqual(f.tools.list(), []);
    assert.deepEqual(await f.load(), ['demo']);
  }
});

test('R45-3 迁移不可恢复、缺键、注册不一致、健康失败及依赖未就绪一律回退', async () => {
  await f.start();
  const old = f.store.current('demo');
  const next = { version: '2', permissions: ['rpc.register'] };
  const reject = async (reason: RegExp): Promise<void> => {
    await assert.rejects(f.registry.upgrade('demo', f.manager, f.approve(await f.preview())), reason);
    assert.equal(f.manager.isStarted('demo'), true);
    assert.equal(f.manager.rpcMethods().length, 0);
    assert.deepEqual(f.tools.list().map((item) => item.description), ['1']);
    assert.deepEqual(f.store.current('demo'), old);
    assert.equal(readFileSync(join(f.data, 'old.json'), 'utf8'), '{"visits":3}');
  };
  f.write({ ...next, dataVersion: '2' });
  await reject(/无法自动恢复/u);
  f.write({ ...next, dataVersion: '2', migration: { from: 'legacy', rename: { missing: 'new' } } });
  await reject(/迁移失败/u);
  assert.equal(f.imports.length, 1);
  f.write(next, '', 'permissions: []');
  await reject(/元数据/u);
  f.write({ ...next, contributions: { tools: [], rpc: [] } });
  await reject(/贡献/u);
  f.write(next, '', "inject: ['missing']");
  await reject(/依赖/u);
  f.write({ ...next, dataVersion: '2', migration: { from: 'legacy', rename: { old: 'new' } } },
    'healthCheck() { return false; }');
  await reject(/健康/u);
  assert.equal(existsSync(join(f.data, 'new.json')), false);
});

test('R45-4 组合第二项启动失败，逆序撤销新增项并恢复原本的运行插件', async () => {
  await f.start();
  f.write({ name: 'one' });
  f.write({ name: 'two' }, 'healthCheck() { return false; }');
  const profiles = new PluginProfileStore(f.workspaceRoot);
  const profile = { name: 'batch', plugins: ['one', 'two'] };
  const result = await profiles.applyProfile(f.manager, f.pluginsDir, f.registry, profile);
  assert.deepEqual(result.started, ['demo']);
  assert.deepEqual(result.failed, ['two']);
  assert.deepEqual(result.unrestored, []);
  assert.deepEqual(f.tools.list().map((item) => item.name), ['demo_tool']);
  assert.deepEqual((await f.registry.list()).map((item) => item.name), ['demo']);
  f.write({ name: 'two' });
  const retry = await profiles.applyProfile(f.manager, f.pluginsDir, f.registry, profile);
  assert.deepEqual(retry.started, ['one', 'two']);
  const repeat = await profiles.applyProfile(f.manager, f.pluginsDir, f.registry, profile);
  assert.deepEqual(repeat.activated, []);
  assert.deepEqual(repeat.installed, []);
});

test('R45-5 同一插件两个实例互斥，旧版本条件失效及超宿主上限都不再导入', async () => {
  await f.start();
  f.write({ version: '2', permissions: ['rpc.register'] });
  const approval = f.approve(await f.preview());
  const other = f.createManager();
  const second = new PluginRegistry({ ...f.registry.options }, f.loader);
  await assert.rejects(f.load(other), /其他实例/u);
  await assert.rejects(second.upgrade('demo', other, approval), /其他实例/u);
  await assert.rejects(second.remove('demo'), /其他实例/u);
  const outcomes = await Promise.allSettled([
    second.upgrade('demo', f.manager, approval), f.registry.upgrade('demo', f.manager, approval),
  ]);
  assert.equal(outcomes.filter((item) => item.status === 'fulfilled').length, 1);
  await f.manager.disposeAll();
  const restricted = f.createManager(PermissionGate.denyAll());
  await assert.rejects(f.load(restricted));
  const refused = await f.preview(restricted);
  assert.deepEqual(refused.permissions.denied, ['rpc.register']);
  await assert.rejects(second.upgrade('demo', restricted, f.approve(refused)));
  assert.equal(f.imports.length, 2);
});
