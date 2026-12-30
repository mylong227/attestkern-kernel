/**
 * Wave2 / plugin：`PluginManager` 的依赖注入、RPC 面与失败回收。
 *
 * 判据口径：真实 `Container` / `RegistryToolPort`（内存实现），插件用内联对象；
 * **不加载插件包、不起 Worker**。补足既有 pluginDomain 判据未覆盖的分支。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { Plugin } from '../../../../src/contracts/ports/plugin/plugin.ts';
import { Container as RealContainer } from '../../../../src/kernel/composition/container.ts';
import { PermissionGate } from '../../../../src/kernel/plugin/permissionGate.ts';
import { PluginManager } from '../../../../src/kernel/plugin/pluginManager.ts';
import { RegistryToolPort } from '../../../../src/kernel/adapters/tool/registryToolPort.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';

const definitionOf = (name: string): ToolDefinition => ({
  name,
  description: `tool ${name}`,
  parameters: { type: 'object', properties: {} },
});

const pluginOf = (
  name: string,
  apply: Plugin['apply'],
  meta: Omit<Plugin['meta'], 'name'> = {},
  effect?: Plugin['effect'],
): Plugin => ({ meta: { name, ...meta }, apply, ...(effect !== undefined ? { effect } : {}) });

test('依赖注入：inject 未就绪不启动，registerService 后立即启动', async () => {
  const container = new RealContainer();
  const manager = new PluginManager(container);
  let applied = 0;
  await manager.register(
    pluginOf('waiter', () => {
      applied += 1;
    }, { inject: ['dep.service'] }),
  );
  assert.equal(manager.isStarted('waiter'), false);
  assert.deepEqual(manager.names(), ['waiter']);
  await manager.registerService('dep.service', { ready: true });
  assert.equal(applied, 1);
  assert.equal(manager.isStarted('waiter'), true);
  await assert.rejects(
    () => manager.registerService('dep.service', { ready: false }),
    /服务重复注册: dep\.service/u,
  );
});

for (const ready of [true, false]) {
  test(`onService：${ready ? '立即' : '延迟'}通知只交付同一份受限工具视图`, async () => {
    const manager = new PluginManager(new RealContainer());
    const registry = new RegistryToolPort();
    if (ready) await manager.registerService('port.tools', registry);
    const seen: ToolPort[] = [];
    await manager.register(pluginOf('listener', (context) => {
      context.onService('port.tools', (value) => {
        const tools = context.services.get<ToolPort>('port.tools');
        assert.equal(value, tools);
        seen.push(tools);
      });
    }));
    if (!ready) await manager.registerService('port.tools', registry);
    assert.equal(seen.length, 1);
    const [tools] = seen;
    assert.ok(tools);
    assert.notEqual(tools, registry);
    await assert.rejects(
      tools.execute({ id: 'c', name: 'sample', arguments: {} }, { sessionId: 's', workspaceRoot: '' }),
      /插件不得直接执行工具/u,
    );
  });
}

test('插件不能抢注或替换宿主的工具和沙箱端口', async () => {
  const container = new RealContainer();
  const manager = new PluginManager(container);
  await manager.register(pluginOf('listener', (context) => {
    for (const name of ['port.tools', 'port.sandbox']) {
      assert.throws(() => context.services.register(name, {}), /宿主端口/u);
      assert.throws(() => context.services.overwrite({ name }, {}), /宿主端口/u);
      assert.throws(() => context.registerService(name, {}), /宿主端口/u);
      assert.equal(container.has(name), false);
    }
  }));
  assert.equal(manager.isStarted('listener'), true);
});

test('onService：服务已就绪立即回调；未就绪排队，registerService 时一次性唤醒', async () => {
  const container = new RealContainer();
  const manager = new PluginManager(container);
  const immediate: unknown[] = [];
  const deferred: unknown[] = [];
  await manager.register(
    pluginOf('listener', (context) => {
      context.onService('ready.now', (service) => immediate.push(service));
      context.onService('late.arrival', (service) => deferred.push(service));
    }),
  );
  container.register('ready.now', 'now');
  // 已注册的服务不会触发上面的回调（回调发生在 apply 时）；这里重新注册一个订阅者验证立即路径。
  await manager.register(
    pluginOf('late-listener', (context) => {
      context.onService('ready.now', (service) => immediate.push(service));
    }),
  );
  assert.deepEqual(immediate, ['now']);
  await manager.registerService('late.arrival', 'late');
  assert.deepEqual(deferred, ['late']);
});

test('apply 抛错：插件被移除，apply 期间新增的工具/RPC 按归属回收（旧工具不受影响）', async () => {
  const container = new RealContainer();
  const registry = new RegistryToolPort();
  registry.register(definitionOf('host_tool'), async () => ({ callId: 'c', ok: true }));
  container.register('port.tools', registry);
  const manager = new PluginManager(container);
  await assert.rejects(
    () =>
      manager.register(
        pluginOf(
          'bad-plugin',
          async (context) => {
            const tools = context.services.get<RegistryToolPort>('port.tools');
            tools.register(definitionOf('orphan'), async () => ({ callId: 'c', ok: true }));
            context.registerRpc('bad.rpc', async () => 1);
            await Promise.resolve();
            throw new Error('apply boom');
          },
          { permissions: ['rpc.register'] },
        ),
      ),
    /apply boom/u,
  );
  assert.deepEqual(manager.names(), []);
  assert.equal(manager.isStarted('bad-plugin'), false);
  assert.deepEqual(
    registry.list().map((definition) => definition.name),
    ['host_tool'],
  );
  assert.deepEqual(manager.rpcMethods(), []);
});

test('RPC：声明权限后注册；rpcMethods/rpcHandlerOf 可内省；卸载即回收', async () => {
  const manager = new PluginManager(new RealContainer());
  const handler = async (): Promise<unknown> => 'ok';
  await manager.register(
    pluginOf(
      'rpc-plugin',
      (context) => {
        context.registerRpc('rpc-plugin.echo', handler);
      },
      { permissions: ['rpc.register'] },
    ),
  );
  assert.deepEqual(manager.rpcMethods(), [{ method: 'rpc-plugin.echo', plugin: 'rpc-plugin' }]);
  const guarded = manager.rpcHandlerOf('rpc-plugin.echo');
  assert.ok(guarded);
  assert.equal(await guarded({}), 'ok');
  assert.equal(manager.rpcHandlerOf('missing'), undefined);
  await manager.uninstall('rpc-plugin');
  await assert.rejects(guarded({}), /停止接收/u);
  assert.deepEqual(manager.rpcMethods(), []);
});

test('RPC：未声明权限 / 与宿主保留名冲突 / 与其他插件重名 ⇒ 注册即拒', async () => {
  const manager = new PluginManager(new RealContainer());
  manager.setReservedRpcProvider(() => new Set(['host.builtin']));
  await assert.rejects(
    () => manager.register(pluginOf('no-perm', (context) => {
      context.registerRpc('no-perm.x', async () => 1);
    })),
    /未声明 'rpc\.register' 权限/u,
  );
  await assert.rejects(
    () =>
      manager.register(
        pluginOf(
          'reserved',
          (context) => {
            context.registerRpc('host.builtin', async () => 1);
          },
          { permissions: ['rpc.register'] },
        ),
      ),
    /与宿主内置方法冲突/u,
  );
  await manager.register(
    pluginOf(
      'owner',
      (context) => {
        context.registerRpc('shared.method', async () => 1);
      },
      { permissions: ['rpc.register'] },
    ),
  );
  await assert.rejects(
    () =>
      manager.register(
        pluginOf(
          'thief',
          (context) => {
            context.registerRpc('shared.method', async () => 2);
          },
          { permissions: ['rpc.register'] },
        ),
      ),
    /已被插件 "owner" 注册/u,
  );
  assert.deepEqual(manager.names(), ['owner']);
});

test('uninstall：停止 effect + 回收本插件工具（同名旧工具保留）+ 清理启动标记', async () => {
  const container = new RealContainer();
  const registry = new RegistryToolPort();
  container.register('port.tools', registry);
  const manager = new PluginManager(container);
  const effects: string[] = [];
  await manager.register(
    pluginOf(
      'worker-plugin',
      (context) => {
        const tools = context.services.get<RegistryToolPort>('port.tools');
        tools.register(definitionOf('w1'), async () => ({ callId: 'c', ok: true }));
        tools.register(definitionOf('w2'), async () => ({ callId: 'c', ok: true }));
      },
      {},
      () => {
        effects.push('worker-plugin');
      },
    ),
  );
  assert.equal(manager.isStarted('worker-plugin'), true);
  await manager.uninstall('worker-plugin');
  assert.deepEqual(effects, ['worker-plugin']);
  assert.deepEqual(registry.list(), []);
  assert.equal(manager.isStarted('worker-plugin'), false);
  // 未知插件静默返回。
  await manager.uninstall('ghost');
});

test('disposeAll：按注册逆序卸载（effect 逆序执行）', async () => {
  const manager = new PluginManager(new RealContainer());
  const effects: string[] = [];
  for (const name of ['p1', 'p2', 'p3']) {
    await manager.register(
      pluginOf(name, () => undefined, {}, () => {
        effects.push(name);
      }),
    );
  }
  await manager.disposeAll();
  assert.deepEqual(effects, ['p3', 'p2', 'p1']);
  assert.deepEqual(manager.names(), []);
});

test('无 port.tools：插件照常启动/卸载（工具快照为空，不误伤）', async () => {
  const container = new RealContainer();
  const manager = new PluginManager(container);
  let applied = 0;
  await manager.register(
    pluginOf('no-tools', () => {
      applied += 1;
    }),
  );
  assert.equal(applied, 1);
  await manager.uninstall('no-tools');
  assert.deepEqual(manager.names(), []);
});

test('port.tools 形状不完整（无 list）：按「无工具端口」处理，不捕获增量', async () => {
  const container = new RealContainer();
  const fake = {
    name: 'broken-tools',
    execute: async () => ({ callId: 'c', ok: true }),
  } as unknown as ToolPort;
  container.register('port.tools', fake);
  const manager = new PluginManager(container);
  await manager.register(pluginOf('shape-plugin', () => undefined));
  assert.equal(manager.isStarted('shape-plugin'), true);
  await manager.uninstall('shape-plugin');
  assert.deepEqual(manager.names(), []);
});

test('注册：权限门禁拒绝时不落表；重名注册拒绝', async () => {
  const manager = new PluginManager(new RealContainer(), PermissionGate.fromList(['fs.read']));
  await assert.rejects(
    () =>
      manager.register(
        pluginOf('greedy', () => undefined, { permissions: ['proc.exec'] }),
      ),
    /proc\.exec/u,
  );
  assert.deepEqual(manager.names(), []);
  await manager.register(pluginOf('ok', () => undefined));
  await assert.rejects(
    () => manager.register(pluginOf('ok', () => undefined)),
    /插件重复注册: ok/u,
  );
});

test('context.registerService：重名注册的拒绝被接住（记录告警，不把宿主带走）', async () => {
  const container = new RealContainer();
  const manager = new PluginManager(container);
  await manager.register(
    pluginOf('service-plugin', async (context) => {
      context.registerService('dup.service', 1);
      context.registerService('dup.service', 2);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }),
  );
  assert.equal(container.get<number>('dup.service'), 1);
  assert.equal(manager.isStarted('service-plugin'), true);
});


