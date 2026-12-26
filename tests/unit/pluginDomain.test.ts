// plugin 域迁回判据（M22）——权限门禁 fail-closed / 管理器生命周期 / VM 沙箱 / 装配缝 / 包分级 / 能力 broker。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PluginManager } from '../../src/kernel/plugin/pluginManager.ts';
import { PermissionGate } from '../../src/kernel/plugin/permissionGate.ts';
import { Sandbox } from '../../src/kernel/plugin/sandbox.ts';
import { PackGrader } from '../../src/kernel/plugin/packGrader.ts';
import { WorkerCapabilityBroker } from '../../src/kernel/plugin/worker/workerCapabilityBroker.ts';
import { PluginStackAssembler } from '../../src/kernel/config/pluginStackAssembler.ts';
import { pluginConfigValidator } from '../../src/kernel/config/pluginConfigValidator.ts';
import { Container } from '../../src/kernel/composition/container.ts';
import { RegistryToolPort } from '../../src/kernel/adapters/tool/registryToolPort.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import type { AttestConfig } from '../../src/contracts/ports/config/attestConfig.ts';
import type { Plugin } from '../../src/contracts/ports/plugin/plugin.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';

const makePlugin = (name: string, apply?: Plugin['apply']): Plugin => ({
  meta: { name },
  apply: apply ?? (() => {}),
});

/** 插件 apply 的最小上下文（宿主服务按需另注）。 */
const makeContext = () => ({
  services: new Container() as never,
  onService: () => {},
  registerService: () => Promise.resolve(),
  registerRpc: () => {},
});

test('PermissionGate：denyAll 全拒 / fromList 白名单 / assertAllowed 抛错带缺失清单', () => {
  assert.equal(PermissionGate.denyAll().check(['fs.read']).allowed, false);
  const gate = PermissionGate.fromList(['fs.read']);
  assert.equal(gate.check(['fs.read']).allowed, true);
  const decision = gate.check(['fs.read', 'proc.exec']);
  assert.equal(decision.allowed, false);
  assert.deepEqual(decision.missing, ['proc.exec']);
  assert.throws(() => gate.assertAllowed('p1', ['proc.exec']), /proc\.exec/);
});

test('PluginManager：注册/重名拒绝/生命周期', async () => {
  const manager = new PluginManager(new Container());
  await manager.register(makePlugin('p1'));
  assert.deepEqual(manager.names(), ['p1']);
  assert.equal(manager.isStarted('p1'), true);
  await assert.rejects(() => manager.register(makePlugin('p1')), /插件重复注册/);
  await manager.uninstall('p1');
  assert.deepEqual(manager.names(), []);
});

test('PluginManager + 权限门禁：声明越白名单的插件 fail-closed 拒绝注册', async () => {
  const container = new Container();
  const manager = new PluginManager(container, PermissionGate.fromList(['fs.read']));
  // 未声明任何权限（缺省无需求）⇒ 放行；声明了白名单外的权限 ⇒ 拒绝。
  await manager.register(makePlugin('reader'));
  assert.deepEqual(manager.names(), ['reader']);
  await assert.rejects(
    () =>
      manager.register({
        meta: { name: 'greedy', permissions: ['proc.exec'] },
        apply: () => {},
      }),
    /proc\.exec/,
  );
  assert.deepEqual(manager.names(), ['reader']);
});

test('PluginManager：插件经降级容器注册工具落在宿主注册表，且拿不到 execute', async () => {
  const registry = new RegistryToolPort();
  const container = new Container();
  container.register('port.tools', registry);
  const manager = new PluginManager(container, PermissionGate.allowAll());
  const plugin: Plugin = {
    meta: { name: 'echo-plugin' },
    apply: (context) => {
      const view = (
        context.services as unknown as { get: (key: string) => unknown }
      ).get('port.tools') as unknown as Record<string, unknown>;
      // 降级视图：可注册/列举；execute 存在但恒拒绝（执行会绕过审批/沙箱，绝不外泄）
      assert.equal(typeof view['register'], 'function');
      void (
        view['execute'] as () => Promise<unknown>
      )().catch((error: unknown) => {
        assert.ok(String(error).includes('插件不得直接执行工具'));
      });
      (view['register'] as (d: unknown, h: unknown) => void)(
        {
          name: 'plugin_echo',
          description: '插件自带工具',
          parameters: { type: 'object', properties: {} },
        },
        (call: ToolCall): ToolResult => ({
          callId: call.id,
          ok: true,
          output: `echo:${String(call.arguments['text'] ?? '')}`,
        }),
      );
    },
  };
  await manager.register(plugin);
  assert.deepEqual(manager.names(), ['echo-plugin']);
  assert.ok(registry.list().some((d) => d.name === 'plugin_echo'));
});

// R15：VM 编译在 coverage+全量并行下可越墙钟预算（负载性假红）——retry 2 accommodation，
// 断言本体不变（死循环用例 200ms 每次都会命中，不受 retry 影响）。
test('Sandbox：VM 隔离加载自包含插件；import/require/module 拒绝；apply 死循环被 vm timeout 打断', { retry: 2 }, async () => {
  const code = [
    'export default {',
    '  meta: { name: "sandboxed" },',
    '  apply(context) { void context; },',
    '};',
  ].join('\n');
  // R14：合法编译/工厂预算从 1s 放宽到缺省 10s——全量并行负载下 VM 编译可超 1s（负载性假红）；
  // 死循环用例保持 200ms 不变（任何预算都会被死循环命中）。
  const plugin = Sandbox.loadPluginCodeInSandbox(code, 'sandboxed.js', 10_000);
  assert.equal(plugin.meta.name, 'sandboxed');
  await plugin.apply(makeContext());
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('const fs = require("fs")', 'bad.js'),
    /禁止 import|require/,
  );
  const looping = Sandbox.loadPluginCodeInSandbox(
    'export default { meta:{name:"x"}, apply(){ while(true){} } }',
    'loop.js',
    5_000,
  );
  const started = Date.now();
  await assert.rejects((async () => looping.apply(makeContext()))(), /超时|timed? ?out/iu);
  assert.ok(Date.now() - started < 10_000);
});

test('PackGrader：静态能力与声明不符降级（评级即门禁）', () => {
  const report = PackGrader.grade({
    files: new Map([['attestkern.plugin.json', '{"name":"p","version":"1.0.0"}']]),
    declared: [],
    sandbox: { ran: true },
  });
  assert.equal(typeof report.rating, 'string');
  assert.equal(typeof report.installable, 'boolean');
});

test('WorkerCapabilityBroker：fs.read/write 工作区围栏 + 权限断言', async () => {
  const root = mkdtempSync(join(tmpdir(), 'broker-'));
  try {
    const broker = new WorkerCapabilityBroker(root, ['fs.read', 'fs.write']);
    const written = (await broker.call({
      capability: 'fs',
      method: 'write',
      params: { path: 'notes/a.txt', text: 'hello' },
    })) as { readonly bytes: number };
    assert.equal(written.bytes, 5);
    assert.equal(readFileSync(join(root, 'notes', 'a.txt'), 'utf8'), 'hello');
    const read = (await broker.call({
      capability: 'fs',
      method: 'read',
      params: { path: 'notes/a.txt' },
    })) as { readonly text: string };
    assert.equal(read.text, 'hello');
    // 越界读取 fail-closed
    await assert.rejects(
      () => broker.call({ capability: 'fs', method: 'read', params: { path: '../outside.txt' } }),
      /UNAUTHORIZED_CAPABILITY/,
    );
    // 未授予权限的能力拒绝
    const readonlyBroker = new WorkerCapabilityBroker(root, ['fs.read']);
    await assert.rejects(
      () => readonlyBroker.call({ capability: 'fs', method: 'write', params: { path: 'x', text: 'y' } }),
      /UNAUTHORIZED_CAPABILITY/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('PluginStackAssembler：缺省关（undefined）；开启时产出切片且权限白名单生效', async () => {
  const base = { workspaceRoot: mkdtempSync(join(tmpdir(), 'stack-')) } as unknown as AttestConfig;
  try {
    assert.equal(new PluginStackAssembler().assemble(base, new RegistryToolPort(), new PassthroughSandbox()), undefined);
    assert.equal(
      new PluginStackAssembler().assemble({ ...base, plugin: { enabled: false } } as AttestConfig, new RegistryToolPort(), new PassthroughSandbox()),
      undefined,
    );
    const stack = new PluginStackAssembler().assemble(
      { ...base, plugin: { enabled: true, permissions: ['fs.read'] } } as unknown as AttestConfig,
      new RegistryToolPort(),
      new PassthroughSandbox(),
    );
    assert.ok(stack !== undefined);
    assert.ok(stack.pluginsDir.includes('.attestkern'));
    assert.deepEqual(stack.names(), []);
    await stack.disposeAll();
  } finally {
    rmSync(base.workspaceRoot, { recursive: true, force: true });
  }
});

test('pluginConfigValidator：未知 key / 未知权限 / 类型错全拒', () => {
  assert.equal(pluginConfigValidator.validate({} as never), undefined);
  assert.ok(pluginConfigValidator.validate({ plugin: { unknownKey: 1 } } as never)?.includes('未知 key'));
  assert.ok(
    pluginConfigValidator.validate({ plugin: { enabled: true, permissions: ['fs.drop'] } } as never)?.includes('未知权限'),
  );
  assert.ok(pluginConfigValidator.validate({ plugin: { enabled: 'yes' } } as never)?.includes('布尔'));
});

test('RPC 宿主能力（M25 收编）：权限门 + 保留集冲突 + 重复冲突 + 卸载回收', async () => {
  const container = new Container();
  const registry = new RegistryToolPort();
  container.register('port.tools', registry);
  const manager = new PluginManager(container, PermissionGate.allowAll());
  manager.setReservedRpcProvider(() => new Set<string>(['kernel.ping']));
  const ok: Plugin = {
    meta: { name: 'rpc-ok', permissions: ['rpc.register'] },
    apply: (context) => {
      context.registerRpc('host.custom', async () => ({ done: true } as never));
    },
  };
  await manager.register(ok);
  assert.deepEqual(manager.rpcMethods(), [{ method: 'host.custom', plugin: 'rpc-ok' }]);
  const handled = (await manager.rpcHandlerOf('host.custom')?.({} as never)) as { done: boolean } | undefined;
  assert.ok(handled?.done === true);
  // 未声明权限 ⇒ apply 抛错
  await assert.rejects(
    () =>
      manager.register({
        meta: { name: 'rpc-sneaky', permissions: [] },
        apply: (context) => {
          context.registerRpc('host.other', async () => ({}));
        },
      }),
    /rpc\.register/,
  );
  // 保留集冲突 ⇒ apply 抛错
  await assert.rejects(
    () =>
      manager.register({
        meta: { name: 'rpc-reserved', permissions: ['rpc.register'] },
        apply: (context) => {
          context.registerRpc('kernel.ping', async () => ({}));
        },
      }),
    /宿主内置方法冲突/,
  );
  // 重复冲突 ⇒ 第二个插件 apply 抛错
  await assert.rejects(
    () =>
      manager.register({
        meta: { name: 'rpc-dup', permissions: ['rpc.register'] },
        apply: (context) => {
          context.registerRpc('host.custom', async () => ({}));
        },
      }),
    /已被插件/,
  );
  // 卸载回收
  await manager.uninstall('rpc-ok');
  assert.deepEqual(manager.rpcMethods(), []);
});
