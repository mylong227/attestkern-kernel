import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import type { PluginApplyContext } from '../../src/contracts/ports/plugin/pluginApplyContext.ts';
import type { Plugin } from '../../src/contracts/ports/plugin/plugin.ts';
import { InstalledPluginLoader } from '../../src/kernel/plugin/installedPluginLoader.ts';
import { pluginFiles } from '../../src/kernel/plugin/pluginFiles.ts';
import { PluginProfileStore } from '../../src/kernel/plugin/pluginProfileStore.ts';
import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';
import { PluginWorkerLimits } from '../../src/kernel/plugin/worker/pluginWorkerLimits.ts';
import { PluginUpgradeFixture } from '../fixtures/pluginUpgradeFixture.ts';

let f: PluginUpgradeFixture;
beforeEach(() => { f = new PluginUpgradeFixture(); });
afterEach(async () => {
  vi.useRealTimers();
  await f.dispose();
});

const loaderOf = (load: () => Promise<Plugin>): InstalledPluginLoader => new InstalledPluginLoader(false, pluginFiles, {
  trustStore: () => undefined, importPlugin: load, createWorker: () => assert.fail('本地受管插件不得降档'),
});

test('R45 工具和 RPC 在健康检查结束前不接单，卸载使旧视图失效', async () => {
  const ready = Promise.withResolvers<boolean>();
  const checking = Promise.withResolvers<void>();
  const definition = {
    name: 'reserved', description: 'test', parameters: { type: 'object' as const, properties: {} },
  };
  let view!: typeof f.tools;
  let calls = 0;
  const tool = async () => {
    calls++;
    return { ok: true, callId: 'x' };
  };
  f.tools.register({ ...definition, name: 'host' }, tool);
  const activation = f.manager.register({
    meta: { name: 'demo', permissions: ['rpc.register'] },
    apply(ctx) {
      view = ctx.services.get<typeof f.tools>('port.tools');
      view.register(definition, tool);
      view.markDeferred(['host', 'reserved']);
      ctx.registerRpc('demo.read', async () => ++calls);
    },
    healthCheck() {
      checking.resolve();
      return ready.promise;
    },
  });
  await checking.promise;
  assert.deepEqual(f.tools.listDirect().map(({ name }) => name), ['host']);
  const rpc = f.manager.rpcHandlerOf('demo.read')!;
  const execute = () => f.tools.execute({ id: 'x', name: 'reserved', arguments: {} }, {
    sessionId: 'session', workspaceRoot: f.workspaceRoot,
  });
  await assert.rejects(rpc({}), /尚未完成启动/u);
  assert.equal((await execute()).ok, false);
  assert.equal(calls, 0);
  ready.resolve(true);
  await activation;
  assert.equal(await rpc({}), 1);
  assert.equal((await execute()).ok, true);
  assert.equal(calls, 2);
  await f.manager.disposeAll();
  f.tools.register(definition, tool);
  assert.equal(view.unregister('reserved'), false);
  assert.throws(() => view.markDeferred(['reserved']), /停止接收/u);
  assert.deepEqual(f.tools.listDirect().map(({ name }) => name), ['host', 'reserved']);
});

test('R45 apply 改写元数据不能增加权限，启动失败只清理一次', async () => {
  let stopped = 0;
  const meta = { name: 'demo', permissions: [] as 'rpc.register'[] };
  await assert.rejects(f.manager.register({
    meta,
    apply(ctx) {
      meta.permissions.push('rpc.register');
      meta.name = 'other';
      ctx.registerRpc('other.read', async () => 'unexpected');
    },
    effect: () => { stopped++; },
  }), /未声明/u);
  assert.equal(stopped, 1);
  assert.deepEqual(f.manager.names(), []);
  assert.deepEqual(f.manager.rpcMethods(), []);
});

for (const failure of ['late-start', 'late-stop', 'late-import'] as const) {
  test('R45 ' + failure + ' 未确认停机时不回退也不释放运行锁，核对后才能恢复', async () => {
    await f.start();
    f.write({ version: '2', permissions: ['rpc.register'] });
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let stopped = 0;
    let lateRejected = false;
    const loader = loaderOf(async () => {
      if (failure === 'late-import') {
        entered.resolve();
        await finish.promise;
      }
      return {
        meta: { name: 'demo', version: '2', permissions: ['rpc.register'] },
        async apply(ctx) {
          ctx.registerRpc('temp', async () => 'unready');
          if (failure === 'late-start') {
            entered.resolve();
            await finish.promise;
            assert.throws(() => ctx.registerRpc('late', async () => 'too late'), /停止接收/u);
            lateRejected = true;
          }
        },
        healthCheck: () => false,
        async effect() {
          stopped++;
          if (failure === 'late-stop') {
            entered.resolve();
            await finish.promise;
          }
        },
      };
    });
    const registry = new PluginRegistry(f.registry.options, loader);
    const approval = f.approve(await f.preview());
    vi.useFakeTimers();
    const switching = assert.rejects(registry.upgrade('demo', f.manager, approval), /人工核对|其他实例/u);
    await entered.promise;
    await vi.advanceTimersByTimeAsync(PluginWorkerLimits.DEFAULT_ACTIVATION_TIMEOUT_MS + PluginWorkerLimits.DEACTIVATE_TIMEOUT_MS + 1);
    await switching;
    assert.equal(f.manager.isStarted('demo'), false);
    assert.deepEqual(f.tools.list(), []);
    assert.deepEqual(f.manager.rpcMethods(), []);
    assert.deepEqual(f.store.pending(), ['demo']);
    await assert.rejects(f.load(f.createManager()), /其他实例/u);
    finish.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await f.manager.disposeAll();
    assert.equal(lateRejected, failure === 'late-start');
    assert.equal(stopped, failure === 'late-import' ? 0 : 1);
    vi.useRealTimers();
    assert.deepEqual(await f.load(), ['demo']);
    assert.equal(f.tools.list()[0]?.description, '1');
    assert.deepEqual(f.store.pending(), []);
  });
}

test('R45 组合卸载超时明确记录未恢复对象，重试停止时不重复 effect', async () => {
  await f.start({}, 'effect() { return new Promise(resolve => setTimeout(resolve, 5000)); }');
  vi.useFakeTimers();
  const applying = new PluginProfileStore(f.workspaceRoot).applyProfile(
    f.manager, f.pluginsDir, f.registry, { name: 'empty', plugins: [] },
  );
  await vi.advanceTimersByTimeAsync(PluginWorkerLimits.DEACTIVATE_TIMEOUT_MS + 1);
  const result = await applying;
  assert.deepEqual(result.failed, ['demo']);
  assert.deepEqual(result.unrestored, ['demo']);
  assert.deepEqual(result.started, []);
  await vi.advanceTimersByTimeAsync(5000);
  await f.manager.disposeAll();
});

test('R45 在停止旧版期间改写迁移结果，保留原数据并隔离冲突证据', async () => {
  f.write();
  await f.registry.install('demo');
  const loader = loaderOf(async () => ({
    meta: { name: 'demo' }, apply() {},
    effect() {
      const dir = dirname(f.data);
      const staged = readdirSync(dir).find((file) => file.endsWith('.migrated'))!;
      writeFileSync(join(dir, staged, 'new.json'), 'false');
    },
  }));
  await loader.load(f.manager, f.pluginsDir, { trustHome: f.home, workspaceRoot: f.workspaceRoot });
  f.write({ version: '2', dataVersion: 'v2', migration: { from: 'legacy', rename: { old: 'new' } } });
  const approval = f.approve(await f.preview());
  await assert.rejects(f.registry.upgrade('demo', f.manager, approval), /隔离/u);
  assert.deepEqual([...f.store.artifacts.data(f.data).keys()], ['old.json']);
  assert.equal(f.store.current('demo')?.version, '1');
  assert.deepEqual(f.store.pending(), ['demo']);
  await assert.rejects(f.load(), /隔离/u);
  assert.deepEqual(f.imports, []);
});

test('R45 保存的上下文不能在就绪后扩权或自行撤销已承诺的本地工具', async () => {
  const contributions = { tools: ['owned'], rpc: [] };
  f.write({ contributions, permissions: ['rpc.register'] });
  await f.registry.install('demo', f.manager);
  let retained!: PluginApplyContext;
  const bind = (name: string) => retained.services.get<typeof f.tools>('port.tools').register({
    name, description: 'controlled', parameters: { type: 'object', properties: {} },
  }, async () => ({ ok: true, callId: 'x' }));
  const loader = loaderOf(async () => ({
    meta: { name: 'demo', permissions: ['rpc.register'] },
    apply(ctx) {
      retained = ctx;
      bind('owned');
    },
  }));
  await loader.load(f.manager, f.pluginsDir, { trustHome: f.home, workspaceRoot: f.workspaceRoot });
  assert.throws(() => bind('extra'), /超出批准/u);
  assert.throws(() => retained.registerRpc('undeclared', async () => 'x'), /超出批准/u);
  assert.throws(() => retained.registerService('version', 1), /服务注册权限/u);
  assert.throws(() => retained.services.register('version', 1), /服务注册权限/u);
  assert.throws(() => retained.services.overwrite('version', 1), /服务注册权限/u);
  assert.equal(retained.services.has('version'), false);
  const view = retained.services.get<typeof f.tools>('port.tools');
  assert.equal(view.unregister('owned'), false);
  assert.deepEqual(f.manager.inspect('demo').tools, ['owned']);
  assert.deepEqual(f.manager.rpcMethods(), []);
});

test('R45 组合预检后被另一实例重装的代次不得加载或清理', async () => {
  f.write({ name: 'other' });
  const second = new PluginRegistry(f.registry.options, f.loader);
  await f.manager.register({
    meta: { name: 'baseline' }, apply() {},
    async effect() {
      await second.remove('other');
      f.write({ name: 'other', version: '2' });
      await second.install('other');
    },
  });
  const result = await new PluginProfileStore(f.workspaceRoot).applyProfile(
    f.manager, f.pluginsDir, f.registry, { name: 'batch', plugins: ['other'] },
  );
  assert.deepEqual(result.failed, ['other']);
  assert.ok(result.unrestored?.includes('other'));
  assert.equal(f.store.current('other')?.version, '2');
  assert.deepEqual(f.imports, []);
});

test('R45 旧版停止期间撤销信任后禁止换入，恢复不能重发授权', async () => {
  f.write();
  await f.registry.install('demo');
  const loader = loaderOf(async () => ({
    meta: { name: 'demo' }, apply() {},
    effect() { assert.ok(f.store.trust.revoke('demo')); },
  }));
  await loader.load(f.manager, f.pluginsDir, { trustHome: f.home, workspaceRoot: f.workspaceRoot });
  f.write({ version: '2' });
  const approval = f.approve(await f.preview());
  await assert.rejects(f.registry.upgrade('demo', f.manager, approval), /隔离/u);
  assert.equal(f.store.current('demo')?.version, '1');
  assert.equal(f.store.trust.decide('demo', '').code, 'record-missing');
  assert.deepEqual(f.imports, []);
  assert.deepEqual(f.store.pending(), ['demo']);
});

test('R45 激活写入合法 JSON 后提交与重启均保留更新', async () => {
  await f.start();
  f.write({ version: '2', permissions: ['store.write'] });
  const loader = loaderOf(async () => ({
    meta: { name: 'demo', version: '2', permissions: ['store.write'] },
    apply() { writeFileSync(join(f.data, 'visits.json'), '4'); },
  }));
  const registry = new PluginRegistry(f.registry.options, loader);
  const approval = f.approve(await f.preview());
  await registry.upgrade('demo', f.manager, approval);
  await f.manager.disposeAll();
  assert.deepEqual(await f.load(), ['demo']);
  assert.equal(f.store.artifacts.data(f.data).get('visits.json')?.toString(), '4');
  assert.equal(f.store.current('demo')?.version, '2');
});

test('R45 Worker 受控重启可重绑已声明工具，不能注册额外工具', async () => {
  f.origin = 'remote';
  f.write({ contributions: { tools: ['demo__owned'], rpc: [] } });
  await f.registry.install('demo');
  let tools!: typeof f.tools;
  const bind = (name: string) => tools.register({
    name, description: 'worker', parameters: { type: 'object', properties: {} },
  }, async () => ({ ok: true, callId: 'x' }));
  const loader = new InstalledPluginLoader(true, pluginFiles, {
    importPlugin: async () => assert.fail('远端来源只能在 Worker 内运行'),
    trustStore: () => undefined,
    createWorker: () => ({
      meta: { name: 'demo' },
      apply(context) {
        tools = context.services.get<typeof f.tools>('port.tools');
        bind('demo__owned');
      },
      effect() { assert.ok(tools.unregister('demo__owned')); },
    }),
  });
  await loader.load(f.manager, f.pluginsDir, { trustHome: f.home, workspaceRoot: f.workspaceRoot });
  assert.ok(tools.unregister('demo__owned'));
  bind('demo__owned');
  assert.throws(() => bind('demo__extra'), /超出批准/u);
  assert.deepEqual(f.manager.inspect('demo').tools, ['demo__owned']);
});

test('R45 并发卸载只释放一次，不再唤醒已卸载实例', async () => {
  let stops = 0;
  let notified = false;
  await f.manager.register({
    meta: { name: 'demo' },
    apply(ctx) {
      ctx.onService('later', () => { notified = true; });
      const tools = ctx.services.get<typeof f.tools>('port.tools');
      tools.register({
        name: 'claimed', description: 'test', parameters: { type: 'object', properties: {} },
      }, async () => ({ ok: true, callId: 'x' }));
      assert.ok(f.tools.unregister('claimed'));
      assert.equal(tools.unregister('claimed'), false);
    },
    effect() { stops++; },
  });
  await Promise.all([f.manager.uninstall('demo'), f.manager.uninstall('demo')]);
  await f.manager.registerService('later', true);
  assert.equal(stops, 1);
  assert.equal(notified, false);
});

test('R45 激活前目录消失时报告启动失败并恢复未运行的旧版', async () => {
  f.write();
  await f.registry.install('demo');
  f.write({ version: '2' });
  const unavailable = new InstalledPluginLoader(false, {
    entries: () => undefined, exists: pluginFiles.exists,
    parseManifest: pluginFiles.parseManifest, readManifestText: pluginFiles.readManifestText,
  });
  const registry = new PluginRegistry(f.registry.options, unavailable);
  await assert.rejects(registry.upgrade('demo', f.manager, f.approve(await f.preview())), /未完成启动/u);
  assert.equal(f.store.current('demo')?.version, '1');
  assert.deepEqual(f.store.pending(), []);
  assert.deepEqual(f.manager.names(), []);
});

test('R45 预检与加载之间目标消失，失败清单标明实际未启动项', async () => {
  f.write();
  await f.registry.install('demo');
  await f.manager.register({
    meta: { name: 'old' }, apply() {},
    async effect() { await f.registry.remove('demo'); },
  });
  const result = await new PluginProfileStore(f.workspaceRoot).applyProfile(
    f.manager, f.pluginsDir, f.registry, { name: 'batch', plugins: ['demo'] },
  );
  assert.deepEqual(result.failed, ['demo']);
  assert.deepEqual(result.unrestored, ['old']);
  assert.deepEqual(result.started, []);
});

test('R45 组合激活期间出现未请求的实例，核对实际集合并只撤销本次新增项', async () => {
  f.write();
  const loader = loaderOf(async () => ({
    meta: { name: 'demo' },
    async apply() {
      await f.manager.register({ meta: { name: 'external' }, apply() {} });
    },
  }));
  const registry = new PluginRegistry(f.registry.options, loader);
  const result = await new PluginProfileStore(f.workspaceRoot).applyProfile(
    f.manager, f.pluginsDir, registry, { name: 'batch', plugins: ['demo'] },
  );
  assert.deepEqual(result.failed, ['demo']);
  assert.deepEqual(result.started, ['external']);
  assert.deepEqual(result.unrestored, ['external']);
  assert.equal(f.store.current('demo'), undefined);
});

test('R45 切换时在途调用未排空，旧版恢复接单，清理候选但不提交', async () => {
  await f.start({ permissions: ['rpc.register'] }, `apply(ctx) {
    ctx.registerRpc('slow', async () => new Promise(resolve => setTimeout(() => resolve(42), 5000)));
  }`);
  f.write({ version: '2' });
  const approved = f.approve(await f.preview());
  vi.useFakeTimers();
  const pending = f.manager.rpcHandlerOf('slow')!({});
  const refused = assert.rejects(f.registry.upgrade('demo', f.manager, approved), /超时/u);
  await vi.advanceTimersByTimeAsync(PluginWorkerLimits.DEACTIVATE_TIMEOUT_MS + 1);
  await refused;
  assert.ok(f.manager.isStarted('demo'));
  assert.deepEqual(f.store.pending(), []);
  assert.equal(f.store.current('demo')?.version, '1');
  await vi.advanceTimersByTimeAsync(5000);
  assert.equal(await pending, 42);
});

test('R45 宿主健康检查必须是函数且结果严格为 true', async () => {
  for (const [index, body] of [
    'healthCheck() { return {ok:false}; }',
    'healthCheck() { return "false"; }',
    'healthCheck: false',
    'healthCheck: null',
  ].entries()) {
    const name = 'bad-' + String(index);
    f.write({ name }, body);
    await f.registry.install(name);
    await assert.rejects(f.loader.load(f.manager, f.pluginsDir, {
      only: [name], trustHome: f.home, workspaceRoot: f.workspaceRoot,
    }), /健康检查/u);
    assert.deepEqual(f.manager.names(), []);
    assert.deepEqual(f.tools.list(), []);
  }
});

test('R45 关闭时立即停止全部接单，单个清理超时不阻断其他插件，可复核后再次关闭', async () => {
  const slow = Promise.withResolvers<void>();
  const stopping = Promise.withResolvers<void>();
  const stopped: string[] = [];
  for (const name of ['first', 'slow']) {
    await f.manager.register({
      meta: { name, permissions: ['rpc.register'] },
      apply(ctx) { ctx.registerRpc(name + '.read', async () => name); },
      async effect() {
        stopped.push(name);
        if (name === 'slow') {
          stopping.resolve();
          await slow.promise;
        }
      },
    });
  }
  const first = f.manager.rpcHandlerOf('first.read')!;
  assert.equal(await first({}), 'first');
  vi.useFakeTimers();
  const closing = assert.rejects(f.manager.disposeAll(), /超时/u);
  await stopping.promise;
  const accepting = f.manager.isStarted('first');
  await vi.advanceTimersByTimeAsync(2001);
  await closing;
  slow.resolve();
  assert.equal(accepting, false);
  assert.deepEqual(stopped, ['slow', 'first']);
  assert.deepEqual(f.manager.names(), ['slow']);
  assert.equal(f.manager.quarantined('slow'), true);
  assert.deepEqual(f.manager.rpcMethods(), []);
  await assert.rejects(first({}), /停止接收/u);
  await f.manager.disposeAll();
  assert.deepEqual(f.manager.names(), []);
  assert.deepEqual(stopped, ['slow', 'first']);
});

test('R45 多个停机超时保留全部原因，后续只等待原清理任务', async () => {
  const completion = Promise.withResolvers<void>();
  const effects: string[] = [];
  for (const name of ['one', 'two']) {
    await f.manager.register({
      meta: { name }, apply() { return undefined; },
      effect() { effects.push(name); return completion.promise; },
    });
  }
  vi.useFakeTimers();
  const closing = assert.rejects(f.manager.disposeAll(), (error: Error) => {
    assert.ok(error.cause instanceof AggregateError);
    assert.equal(error.cause.errors.length, 2);
    return true;
  });
  await vi.advanceTimersByTimeAsync(4001);
  await closing;
  completion.resolve();
  await f.manager.disposeAll();
  assert.deepEqual(effects, ['two', 'one']);
  assert.deepEqual(f.manager.names(), []);
});

test('R45 注销工具失败仍关闭其他实例，重试只撤回未成功的工具', async () => {
  let stops = 0;
  await f.manager.register({ meta: { name: 'other' }, apply() {}, effect() { stops++; } });
  await f.manager.register({
    meta: { name: 'fault', permissions: ['rpc.register'] },
    apply(ctx) {
      ctx.registerRpc('fault.read', async () => 'ok');
      const tools = ctx.services.get<typeof f.tools>('port.tools');
      for (const name of ['released', 'blocked']) {
        tools.register({ name, description: 'test', parameters: { type: 'object', properties: {} } },
          async call => ({ ok: true, callId: call.id }));
      }
    },
  });
  const unregister = f.tools.unregister.bind(f.tools);
  const failure = new Error('unregister failed');
  const spy = vi.spyOn(f.tools, 'unregister').mockImplementation(name => {
    if (name === 'blocked') throw failure;
    return unregister(name);
  });
  try {
    await assert.rejects(f.manager.disposeAll(), error => error === failure);
    assert.equal(stops, 1);
    assert.deepEqual(f.manager.names(), ['fault']);
    assert.deepEqual(f.manager.rpcMethods(), []);
    assert.deepEqual(f.manager.inspect('fault').tools, ['blocked']);
    spy.mockImplementation(unregister);
    await f.manager.disposeAll();
    assert.deepEqual(spy.mock.calls, [['released'], ['blocked'], ['blocked']]);
    assert.equal(stops, 1);
  } finally {
    spy.mockRestore();
  }
});
