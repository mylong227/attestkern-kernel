/**
 * Wave 9 / plugin 收口补测 C：`Sandbox` 的 console 引导失败兜底、
 * `RemotePlugin` 监督器缺席拒绝重启、`PluginLoader` 远程插件拒绝与远程 Worker 路径。
 *
 * node:vm 用模块桩注入确定性故障（固定引导脚本在真机上无失败路径）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import type { PluginApplyContext } from '../../../../src/contracts/ports/plugin/pluginApplyContext.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolHandler } from '../../../../src/contracts/ports/tool/toolHandler.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

const vmState = vi.hoisted(() => ({ failBootstrap: false, realVm: undefined as unknown }));

vi.mock('node:vm', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  vmState.realVm = actual;
  return {
    ...actual,
    Script: class ScriptMock {
      private readonly code: string;
      private readonly filename: string;
      public constructor(code: string, options?: { readonly filename?: string }) {
        this.code = code;
        this.filename = options?.filename ?? '';
      }
      public runInContext(context: unknown, options?: unknown): unknown {
        if (vmState.failBootstrap && this.filename.includes('__sandbox_console__')) {
          void context;
          void options;
          throw new Error('injected bootstrap failure');
        }
        const RealScript = (vmState.realVm as {
          Script: new (code: string, options?: unknown) => { runInContext: (c: unknown, o?: unknown) => unknown };
        }).Script;
        return new RealScript(this.code).runInContext(context, options);
      }
    },
  };
});

const { Sandbox } = await import('../../../../src/kernel/plugin/sandbox.ts');
const { RemotePlugin } = await import('../../../../src/kernel/plugin/worker/remotePlugin.ts');
const { PluginLoader } = await import('../../../../src/kernel/plugin/pluginLoader.ts');

const tempDirs: string[] = [];

const tempOf = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `attestkern-900c-${prefix}-`));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  vmState.failBootstrap = false;
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Worker 子进程句柄占用时忽略（Windows），临时目录由系统回收。
    }
  }
});

const WORKSPACE = 'C:/ws/attestkern-900c';

/** 本地工具注册表桩（记录注册与注销）。 */
class ToolRegistry implements ToolPort {
  public readonly name = 'tools';
  public readonly definitions: ToolDefinition[] = [];
  public readonly handlers = new Map<string, ToolHandler>();
  public readonly unregistered: string[] = [];

  public list(): readonly ToolDefinition[] {
    return this.definitions;
  }

  public async execute(): Promise<never> {
    throw new Error('not used');
  }

  public readonly register = (definition: ToolDefinition, handler: ToolHandler): void => {
    this.definitions.push(definition);
    this.handlers.set(definition.name, handler);
  };

  public readonly unregister = (name: string): boolean => {
    this.unregistered.push(name);
    return true;
  };
}

const contextOf = (tools: ToolPort): PluginApplyContext =>
  ({
    tools,
    services: {
      // 忠实模拟 ContainerPort：令牌形态与字符串键形态都按 name 归一。
      has: (key: string | { readonly name: string }): boolean =>
        (typeof key === 'string' ? key : key.name) === 'port.tools',
      get: (key: string | { readonly name: string }): unknown =>
        (typeof key === 'string' ? key : key.name) === 'port.tools' ? tools : undefined,
    },
  }) as unknown as PluginApplyContext;

test('沙箱：console 引导失败 ⇒ INTERNAL_ERROR 归一（不把 VM 故障当插件缺陷）', () => {
  vmState.failBootstrap = true;
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('export default { meta: { name: "x" }, apply: () => 1 };', 'demo.js'),
    /沙箱 console 引导失败/u,
  );
  vmState.failBootstrap = false;
  const plugin = Sandbox.loadPluginCodeInSandbox('export default { meta: { name: "x" }, apply: () => 1 };', 'demo.js');
  assert.ok(plugin !== undefined);
});

test('RemotePlugin：重启时监督器未初始化 ⇒ NOT_READY（隔离拒绝臂）', async () => {
  const pluginDir = tempOf('plugin');
  // 插件 apply(context) 经 legacy 视图调 context.services.get('port.tools').register(...)。
  const pluginSource = [
    'export default {',
    '  meta: { name: "demo-plugin" },',
    '  apply: (context) => {',
    '    const tools = context.services.get("port.tools");',
    '    tools.register(',
    '      { name: "echo", description: "echo", parameters: { type: "object", properties: {} } },',
    '      async (call) => ({ callId: call.id, ok: true, output: "echoed" }),',
    '    );',
    '  },',
    '};',
    '',
  ].join('\n');
  writeFileSync(join(pluginDir, 'index.js'), pluginSource, 'utf8');
  const plugin = new RemotePlugin({
    name: 'demo-plugin',
    entryPath: join(pluginDir, 'index.js'),
    workspaceRoot: WORKSPACE,
    requireOsSandbox: false,
    restart: { baseDelayMs: 1, maxAttempts: 1, maxDelayMs: 2 },
  });
  const tools = new ToolRegistry();
  await plugin.apply(contextOf(tools));
  // handler 闭包捕获了 supervisor 引用；restart() 运行时读实例字段 `this.supervisor`。
  // 要进「监督器未初始化」臂必须：捕获实例 state≠ready（触发 ensureRestarted）+ 实例字段断开。
  const priv = plugin as unknown as { supervisor: { state: string } | undefined };
  const supervisor = priv.supervisor;
  assert.ok(supervisor !== undefined);
  supervisor.state = 'failed';
  priv.supervisor = undefined;
  const handler = [...tools.handlers.values()][0];
  assert.ok(handler !== undefined, '应至少注册一个工具');
  const call = { id: 'c1', name: 'echo', arguments: {} } as ToolCall;
  const result = (await handler(call, {
    sessionId: 's1',
    workspaceRoot: WORKSPACE,
  } as never)) as { ok: boolean; error?: string };
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /WORKER_RESTART_FAILED.*Worker 监督器未初始化/u);
  priv.supervisor = supervisor;
  supervisor.state = 'ready';
  await plugin.effect?.();
});

test('PluginLoader.loadInstalledPlugins：source=remote 未显式放行 ⇒ 拒绝且 onError 收到', async () => {
  const pluginsDir = tempOf('plugins');
  const pluginDir = join(pluginsDir, 'remote-x');
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, 'attestkern.plugin.json'),
    JSON.stringify({ name: 'remote-x', version: '0.1.0', entry: 'index.js', source: 'remote' }),
    'utf8',
  );
  writeFileSync(join(pluginDir, 'index.js'), 'export default { meta: { name: "remote-x" }, apply: () => 1 };', 'utf8');
  const errors: string[] = [];
  const manager = {
    names: (): string[] => [],
    register: async (): Promise<void> => undefined,
  } as never;
  const loaded = await PluginLoader.loadInstalledPlugins(manager, pluginsDir, (name, error) => {
    errors.push(`${name}:${String(error)}`);
  });
  assert.deepEqual(loaded, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? '', /远程插件默认不加载/u);
});

test('PluginLoader.loadInstalledPlugins：source=remote 显式放行 ⇒ 走 RemotePlugin（version/permissions 透传）', async () => {
  const pluginsDir = tempOf('plugins-allowed');
  const pluginDir = join(pluginsDir, 'remote-ok');
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, 'attestkern.plugin.json'),
    JSON.stringify({
      name: 'remote-ok',
      version: '1.2.3',
      entry: 'index.js',
      source: 'remote',
      permissions: ['fs.read'],
    }),
    'utf8',
  );
  writeFileSync(join(pluginDir, 'index.js'), 'export default { meta: { name: "remote-ok" }, apply: () => 1 };', 'utf8');
  const registered: unknown[] = [];
  const manager = {
    names: (): string[] => [],
    register: async (plugin: unknown): Promise<void> => {
      registered.push(plugin);
    },
  } as never;
  // 放行开关只到「构造 + register」：RemotePlugin.apply 才起 Worker，此处不经 apply，
  // 所以不 spawn 子进程；version/permissions/workspaceRoot 三个可选字段透传臂在此钉住。
  const loaded = await KernelEnv.withSnapshot({ ATTESTKERN_ALLOW_REMOTE_PLUGINS: '1' }, async () =>
    PluginLoader.loadInstalledPlugins(manager, pluginsDir, () => undefined, ['remote-ok']),
  );
  assert.deepEqual(loaded, ['remote-ok']);
  assert.equal(registered.length, 1);
  const plugin = registered[0] as { meta?: { name?: string; permissions?: readonly string[] } };
  assert.equal(plugin.meta?.name, 'remote-ok');
  assert.deepEqual(plugin.meta?.permissions, ['fs.read']);

  // 无 version / 无 permissions 的裸清单：三个可选字段的「缺省」臂在此钉住。
  const bareDir = join(pluginsDir, 'remote-bare');
  mkdirSync(bareDir, { recursive: true });
  writeFileSync(
    join(bareDir, 'attestkern.plugin.json'),
    JSON.stringify({ name: 'remote-bare', entry: 'index.js', source: 'remote' }),
    'utf8',
  );
  writeFileSync(join(bareDir, 'index.js'), 'export default { meta: { name: "remote-bare" }, apply: () => 1 };', 'utf8');
  const bareRegistered: unknown[] = [];
  const bareManager = {
    names: (): string[] => [],
    register: async (plugin: unknown): Promise<void> => {
      bareRegistered.push(plugin);
    },
  } as never;
  const bareLoaded = await KernelEnv.withSnapshot({ ATTESTKERN_ALLOW_REMOTE_PLUGINS: '1' }, async () =>
    PluginLoader.loadInstalledPlugins(bareManager, pluginsDir, () => undefined, ['remote-bare']),
  );
  assert.deepEqual(bareLoaded, ['remote-bare']);
  const barePlugin = bareRegistered[0] as { meta?: { name?: string; permissions?: readonly string[] } };
  assert.equal(barePlugin.meta?.name, 'remote-bare');
  assert.equal(barePlugin.meta?.permissions, undefined, '清单无 permissions ⇒ meta 不带该字段');
});
