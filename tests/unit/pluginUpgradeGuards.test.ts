import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync, linkSync, mkdirSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { PluginArtifacts } from '../../src/kernel/plugin/pluginArtifacts.ts';
import { PluginProfileStore } from '../../src/kernel/plugin/pluginProfileStore.ts';
import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';
import { PluginUpgradeFixture } from '../fixtures/pluginUpgradeFixture.ts';

let f: PluginUpgradeFixture;
beforeEach(() => { f = new PluginUpgradeFixture(); });
afterEach(async () => { await f.dispose(); });

test('R45-1 准备拒绝链接、超大目录内容、读取超时和取消，不能影响活动实例', async () => {
  await f.start();
  const source = join(f.source, 'demo');
  const path = join(source, 'copy');
  linkSync(join(source, 'index.js'), path);
  await assert.rejects(f.preview(), /链接/u);
  rmSync(path);
  writeFileSync(path, '');
  truncateSync(path, 64 * 1024 * 1024 + 1);
  await assert.rejects(f.preview(), /总字节/u);
  rmSync(path);
  let clock = 0;
  const slow = new PluginArtifacts(() => clock += 100_000);
  assert.throws(() => slow.read(source), /快照超时/u);
  const bytes = Buffer.alloc(1024 * 1024);
  const large = new Map(Array.from({ length: 65 }, (_, i) => [String(i), bytes] as const));
  assert.throws(() => f.store.artifacts.digest(large), /总字节/u);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.registry.previewUpgrade('demo', f.manager, controller.signal), /aborted/iu);
  const moved = join(f.root, 'store');
  renameSync(dirname(f.data), moved);
  symlinkSync(moved, dirname(f.data), 'junction');
  await assert.rejects(f.preview(), /数据目录拒绝/u);
  assert.equal(f.imports.length, 1);
});

test('未托管目录撤销信任失败时保留文件，不会创建删除日志', () => {
  mkdirSync(f.store.directory('local'), { recursive: true });
  vi.spyOn(f.store.trust, 'revoke').mockReturnValueOnce(false);
  assert.throws(() => f.store.remove('local'), { code: 'CONFLICT' });
  assert.ok(existsSync(f.store.directory('local')));
  assert.deepEqual(f.store.pending(), []);
});

test('撤销信任失败时区分新删除和已中断删除，不能丢失未决意图', async () => {
  await f.start();
  await f.manager.disposeAll();
  const dir = join(dirname(f.store.trust.path), 'plugin-releases', f.store.scope, 'demo');
  const revoke = vi.spyOn(f.store.trust, 'revoke').mockReturnValue(false);
  assert.throws(() => f.store.remove('demo'), { code: 'CONFLICT' });
  assert.deepEqual(f.store.pending(), []);
  copyFileSync(join(dir, 'current.json'), join(dir, 'remove.json'));
  await assert.rejects(f.store.reconcile(), { code: 'CONFLICT' });
  assert.deepEqual(f.store.pending(), ['demo']);
  assert.ok(existsSync(f.store.directory('demo')));
  revoke.mockRestore();
  await f.store.reconcile();
  assert.equal(f.store.current('demo'), undefined);
});

test('中断删除与现有代次冲突时不清理其他目录，不重发授权', async () => {
  await f.start();
  await f.manager.disposeAll();
  const dir = join(dirname(f.store.trust.path), 'plugin-releases', f.store.scope, 'demo');
  const intent = join(dir, 'remove.json');
  const actual = f.store.current('demo')!;
  writeFileSync(intent, JSON.stringify({ ...actual, id: 'a'.repeat(36) }));
  await assert.rejects(f.store.reconcile(), { code: 'VERIFICATION_FAILED' });
  assert.equal(f.store.current('demo')?.id, actual.id);
  copyFileSync(join(dir, 'current.json'), intent);
  const quarantine = join(dirname(f.pluginsDir), '.' + actual.id + '.removed');
  mkdirSync(quarantine);
  await assert.rejects(f.store.reconcile(), { code: 'VERIFICATION_FAILED' });
  assert.ok(existsSync(f.store.directory('demo')));
  assert.ok(existsSync(quarantine));
});

test.each([true, false])('旧插件停机时写入必须保留并恢复旧版，原数据目录存在 %s', async existing => {
  const last = join(f.data, 'last.json');
  await f.start({}, `effect() {
    const fs = process.getBuiltinModule('fs');
    fs.mkdirSync(${JSON.stringify(f.data)}, { recursive: true });
    fs.writeFileSync(${JSON.stringify(last)}, '{"count":1}');
  }`);
  if (!existing) rmSync(f.data, { recursive: true });
  f.write({ version: '2' });
  await assert.rejects(f.registry.upgrade('demo', f.manager, f.approve(await f.preview())), { code: 'VERIFICATION_FAILED' });
  assert.equal(readFileSync(last, 'utf8'), '{"count":1}');
  assert.equal(f.manager.isStarted('demo'), true);
  assert.equal(f.store.current('demo')?.version, '1');
  assert.deepEqual(f.store.pending(), []);
});

test('新插件健康检查完成时批准过期，不能发布或替换旧版', async () => {
  await f.start();
  f.write({ version: '2' }, 'async healthCheck() { await new Promise(done => setTimeout(done, 1250)); return true; }');
  const approval = f.approve(await f.preview());
  await assert.rejects(f.registry.upgrade('demo', f.manager, { ...approval, expiresAt: Date.now() + 800 }),
    { code: 'PERMISSION_DENIED' });
  assert.equal(f.store.current('demo')?.version, '1');
  assert.equal(f.manager.isStarted('demo'), true);
  assert.deepEqual(f.store.pending(), []);
});

test('旧版删除已移走目录但尚未清除当前代次，重试可完成清理', async () => {
  await f.start();
  await f.manager.disposeAll();
  rmSync(f.store.directory('demo'), { recursive: true });
  await f.registry.remove('demo');
  assert.equal(f.store.current('demo'), undefined);
  await assert.rejects(f.registry.remove('demo'), { code: 'NOT_FOUND' });
});

test.each(['intent', 'renamed', 'forgotten'])('删除在 %s 中断，启动对账可重复完成清理', async step => {
  await f.start();
  await f.manager.disposeAll();
  const directory = join(dirname(f.store.trust.path), 'plugin-releases', f.store.scope, 'demo');
  const removed = join(dirname(f.pluginsDir), '.' + f.store.current('demo')!.id + '.removed');
  copyFileSync(join(directory, 'current.json'), join(directory, 'remove.json'));
  if (step !== 'intent') renameSync(f.store.directory('demo'), removed);
  if (step === 'forgotten') f.store.forget('demo');
  await f.store.reconcile();
  await f.store.reconcile();
  assert.deepEqual(f.store.pending(), []);
  assert.equal(f.store.current('demo'), undefined);
  assert.equal(existsSync(removed), false);
  assert.equal(existsSync(f.store.directory('demo')), false);
});

test('R45-1 缺失批准、来源名不符或活动身份不符，不能转为自动安装', async () => {
  f.write();
  await assert.rejects(f.preview(), /安装记录/u);
  const other = new PluginRegistry({ ...f.options, sources: [{
    kind: 'local', search: async () => [], get: async () => ({
      manifest: { name: 'other', version: '1' }, source: 'local',
      installFrom: { kind: 'path', path: f.source },
    }),
  }] });
  await assert.rejects(other.install('demo'), /插件名不符/u);
  await f.registry.install('demo');
  await f.manager.register({ meta: { name: 'demo' }, apply: () => undefined });
  await assert.rejects(f.preview(), /实例/u);
  const registry = new PluginRegistry({ ...f.options, registryUrl: '', bundledPlugins: [] });
  await assert.rejects(registry.previewUpgrade('demo', f.manager), /未找到插件/u);
  await f.manager.disposeAll();
  const path = f.store.directory('demo');
  renameSync(path, path + '-saved');
  await assert.rejects(f.registry.install('demo'), /待恢复/u);
  renameSync(path + '-saved', path);
  f.store.forget('demo');
  await assert.rejects(f.load(), /缺失受管/u);
  assert.equal(f.imports.length, 0);
});

test('R45-1 装载校验目录身份与宿主保留方法，工具不能被重复登记或跨插件注销', async () => {
  mkdirSync(join(f.pluginsDir, 'empty'), { recursive: true });
  f.write({ contributions: { tools: [], rpc: ['host'] } });
  await f.registry.install('demo');
  f.manager.setReservedRpcProvider(() => new Set(['host']));
  await assert.rejects(f.load(), /冲突/u);
  assert.equal(f.imports.length, 0);
  await f.registry.remove('demo');
  writeFileSync(join(f.pluginsDir, 'empty', 'attestkern.plugin.json'), '{"name":"wrong"}');
  await assert.rejects(f.load(), /身份/u);
  await f.manager.register({
    meta: { name: 'owner' },
    apply: (context) => {
      const port = context.services.get<typeof f.tools>('port.tools');
      const definition = { name: 'only', description: 'only', parameters: { type: 'object' as const, properties: {} } };
      const handler = async () => ({ ok: true, callId: 'x' });
      port.register(definition, handler);
      assert.throws(() => port.register(definition, handler), /占用/u);
      assert.equal(port.unregister('unknown'), false);
      assert.equal(port.unregister('only'), true);
      port.register(definition, handler);
    },
  });
  assert.equal((await f.tools.execute({ name: 'only', id: 'x', arguments: {} }, { sessionId: 'test', workspaceRoot: f.workspaceRoot })).ok, true);
});

test('R45-4 预检失败清理本次新安装项，拒绝组合自动批准新增权限', async () => {
  f.write({ name: 'one' });
  f.write({ name: 'two', permissions: ['rpc.register'] });
  const store = new PluginProfileStore(f.workspaceRoot);
  const profile = { name: 'batch', plugins: ['one', 'two'] };
  await assert.rejects(store.applyProfile(f.manager, f.pluginsDir, f.registry, profile), /无法解析：two/u);
  assert.equal(existsSync(f.store.directory('one')), false);
  assert.deepEqual(f.imports, []);
  await f.manager.register({ meta: { name: 'external' }, apply: () => undefined });
  f.write({ name: 'two' }, 'healthCheck() { return false; }');
  const result = await store.applyProfile(f.manager, f.pluginsDir, f.registry, profile);
  assert.deepEqual(result.unrestored, ['external']);
  assert.deepEqual(result.failed, ['two']);
  assert.deepEqual(f.tools.list(), []);
});

test('R45-4 组合未就绪的既有插件不能计为成功，安装后清单缺失不启动', async () => {
  const store = new PluginProfileStore(f.workspaceRoot);
  const profile = { name: 'batch', plugins: ['demo'] };
  f.write();
  await assert.rejects(store.applyProfile(f.manager, f.pluginsDir, f.registry, profile, {
    onInstall: () => rmSync(join(f.store.directory('demo'), 'attestkern.plugin.json')),
  }), /无法解析/u);
  await f.manager.register({ meta: { name: 'demo', inject: ['pending'] }, apply: () => undefined });
  const result = await store.applyProfile(f.manager, f.pluginsDir, f.registry, profile);
  assert.deepEqual(result.started, []);
  assert.deepEqual(result.failed, ['demo']);
});

test('R45-5 切换前拒绝尚未恢复的状态，启动中的实例禁止并发卸载', async () => {
  await f.start();
  const approval = f.approve(await f.preview());
  const current = f.store.current('demo')!;
  f.store.save({
    name: 'demo', previous: current, next: current, stage: 'migration',
    dataSnapshot: 'pending', migratedSnapshot: 'pending', hadData: true,
  });
  await assert.rejects(f.registry.upgrade('demo', f.manager, approval), /尚未恢复/u);
  await f.manager.register({
    meta: { name: 'starting' },
    apply: async () => assert.rejects(f.manager.uninstall('starting'), /正在启动/u),
  });
});
