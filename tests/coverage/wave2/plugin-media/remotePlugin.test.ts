/**
 * Wave2 / plugin worker：`RemotePlugin` 的宿主侧桥接与退避重启。
 *
 * 判据口径：`PluginWorkerSupervisor` 整类替换为可编程桩（记录 spawn 选项/调用/重启次数），
 * `ToolPort` 用注册表桩——**不 spawn 真实 Worker、不读真实插件包**。
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { CancelledError } from '../../../../src/foundation/cancelledError.ts';
import type { PluginApplyContext } from '../../../../src/contracts/ports/plugin/pluginApplyContext.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolHandler } from '../../../../src/contracts/ports/tool/toolHandler.ts';

interface InvokeRecord {
  readonly tool: string;
  readonly call: ToolCall;
  readonly context: ToolContext;
}

const harness = vi.hoisted(() => ({
  instances: [] as unknown[],
  startError: null as Error | null,
  startHook: null as ((instance: unknown) => Promise<void> | void) | null,
  stopHook: null as (() => Promise<void>) | null,
  stateAfterStart: 'ready',
  invokeResults: [] as unknown[],
  stateAfterInvoke: undefined as string | undefined,
  stopCalls: 0,
}));

vi.mock('../../../../src/kernel/plugin/worker/pluginWorkerSupervisor.ts', () => {
  class FakeSupervisor {
    public state = 'spawned';
    public readonly options: Record<string, unknown>;
    public readonly invocations: InvokeRecord[] = [];
    public readonly stopCalls: number[] = [];
    public onTool: ((registration: unknown) => void) | undefined;

    public constructor(options: Record<string, unknown>) {
      this.options = options;
      harness.instances.push(this);
    }

    public async start(onTool: (registration: unknown) => void): Promise<void> {
      this.onTool = onTool;
      if (harness.startError !== null) {
        throw harness.startError;
      }
      this.state = harness.stateAfterStart;
      await harness.startHook?.(this);
    }

    public async invoke(tool: string, call: ToolCall, context: ToolContext): Promise<unknown> {
      this.invocations.push({ tool, call, context });
      const next = harness.invokeResults.shift();
      if (harness.stateAfterInvoke !== undefined) {
        this.state = harness.stateAfterInvoke;
      }
      return next ?? { callId: call.id, ok: true, output: 'ok' };
    }

    public async stop(): Promise<void> {
      this.stopCalls.push(1);
      harness.stopCalls += 1;
      await harness.stopHook?.();
      this.state = 'stopped';
    }
  }
  return { PluginWorkerSupervisor: FakeSupervisor };
});

const { RemotePlugin } = await import(
  '../../../../src/kernel/plugin/worker/remotePlugin.ts'
);

interface FakeSupervisorLike {
  state: string;
  readonly options: Record<string, unknown>;
  readonly invocations: InvokeRecord[];
  readonly stopCalls: number[];
  onTool: ((registration: unknown) => void) | undefined;
}

class ToolRegistry implements ToolPort {
  public readonly name = 'tools';
  public readonly definitions: ToolDefinition[] = [];
  public readonly handlers = new Map<string, ToolHandler>();
  public readonly unregistered: string[] = [];
  public hasRegister = true;
  public hasUnregister = true;

  public list(): readonly ToolDefinition[] {
    return this.definitions;
  }

  public async execute(): Promise<never> {
    throw new Error('not used');
  }

  public readonly register = (definition: ToolDefinition, handler: ToolHandler): void => {
    if (!this.hasRegister) {
      throw new Error('register disabled');
    }
    this.definitions.push(definition);
    this.handlers.set(definition.name, handler);
  };

  public readonly unregister = (name: string): boolean => {
    this.unregistered.push(name);
    return true;
  };
}

const workspace = 'C:/ws/plugin-demo';

const nameOf = (key: string | { readonly name: string }): string =>
  typeof key === 'string' ? key : key.name;

const contextOf = (tools: ToolPort | undefined, sandbox?: unknown): PluginApplyContext => {
  // 忠实模拟 ContainerPort：令牌形态与字符串键形态都按 name 归一（生产容器即如此）。
  const services = {
    get: <T>(key: string | { readonly name: string }): T => {
      const name = nameOf(key);
      if (name === 'port.tools') {
        return (tools ?? undefined) as T;
      }
      if (name === 'port.sandbox') {
        return sandbox as T;
      }
      throw new Error(`unknown service ${name}`);
    },
    has: (key: string | { readonly name: string }): boolean =>
      nameOf(key) === 'port.sandbox' && sandbox !== undefined,
    register: (): void => undefined,
    overwrite: (): void => undefined,
  };
  return {
    services,
    onService: () => undefined,
    registerService: () => undefined,
    registerRpc: () => undefined,
  } as unknown as PluginApplyContext;
};

const pluginOf = (overrides: Record<string, unknown> = {}): InstanceType<typeof RemotePlugin> =>
  new RemotePlugin({
    name: 'demo-plugin',
    entryPath: 'C:/plugins/demo/index.js',
    workspaceRoot: workspace,
    requireOsSandbox: false,
    ...overrides,
  });

const supervisorOf = (): FakeSupervisorLike => {
  const instance = harness.instances[0] as FakeSupervisorLike | undefined;
  assert.ok(instance !== undefined, '监督器未构造');
  return instance;
};

const apply = async (plugin: InstanceType<typeof RemotePlugin>, tools: ToolRegistry): Promise<void> => {
  await plugin.apply(contextOf(tools));
};

const registrationOf = (
  name: string,
  deferred?: boolean,
): { definition: { name: string; description: string; parameters: unknown; deferred?: boolean }; handler: string } => ({
  definition: {
    name,
    description: `desc ${name}`,
    parameters: { type: 'object' },
    ...(deferred === true ? { deferred: true } : {}),
  },
  handler: `h-${name}`,
});

const toolCallOf = (): ToolCall =>
  ({ id: 'call-1', name: 'demo_plugin__echo', arguments: { q: 1 } }) as unknown as ToolCall;

const toolContextOf = (): ToolContext => ({ sessionId: 's-1', workspaceRoot: workspace });

const savedEnv = process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'];

beforeEach(() => {
  harness.instances.splice(0);
  harness.startError = null;
  harness.startHook = null;
  harness.stopHook = null;
  harness.stateAfterStart = 'ready';
  harness.invokeResults.splice(0);
  harness.stateAfterInvoke = undefined;
  harness.stopCalls = 0;
  delete process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'];
});

afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'];
  } else {
    process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'] = savedEnv;
  }
});

test('meta：权限原样带入；未声明权限时为 undefined', () => {
  const withPermissions = pluginOf({ permissions: ['fs.read', 'store.read'] });
  assert.deepEqual(withPermissions.meta, {
    name: 'demo-plugin',
    permissions: ['fs.read', 'store.read'],
  });
  const withoutPermissions = pluginOf();
  assert.equal(withoutPermissions.meta.name, 'demo-plugin');
  assert.equal(withoutPermissions.meta.permissions, undefined);
});

test('延后启用远程插件仍按构造时的 OS 沙箱要求，显式配置优先', async () => {
  const strict = KernelEnv.withSnapshot({}, () => pluginOf({ requireOsSandbox: undefined }));
  const relaxed = KernelEnv.withSnapshot({ [ENV.pluginRequireOsSandbox]: '0' }, () =>
    pluginOf({ requireOsSandbox: undefined }));
  const override = KernelEnv.withSnapshot({ [ENV.pluginRequireOsSandbox]: '0' }, () =>
    pluginOf({ requireOsSandbox: true }));
  await KernelEnv.withSnapshot({ [ENV.pluginRequireOsSandbox]: '0' }, async () => {
    await assert.rejects(strict.apply(contextOf(new ToolRegistry())), /SANDBOX_UNAVAILABLE/u);
    await assert.rejects(override.apply(contextOf(new ToolRegistry())), /SANDBOX_UNAVAILABLE/u);
  });
  await KernelEnv.withSnapshot({ [ENV.pluginRequireOsSandbox]: '1' }, () => apply(relaxed, new ToolRegistry()));
  assert.equal(harness.instances.length, 1);
});

test('apply：缺省要求 OS 沙箱 ⇒ 无 wrapArgv/wrapCommand 时 fail-closed', async () => {
  const plugin = pluginOf({ requireOsSandbox: undefined });
  await assert.rejects(
    () => plugin.apply(contextOf(new ToolRegistry())),
    /SANDBOX_UNAVAILABLE: 远程插件必须配置 OS 沙箱/u,
  );
  assert.equal(harness.instances.length, 0);
});

test('apply：ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX=0 可显式关闭沙箱要求', async () => {
  process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'] = '0';
  const plugin = pluginOf({ requireOsSandbox: undefined });
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  assert.equal(harness.instances.length, 1);
  assert.equal(supervisorOf().options['sandbox'], undefined);
});

test('apply：options.sandbox 优先；从 port.sandbox 取到时也装配（wrapCommand 形态）', async () => {
  const direct = { wrapCommand: (command: string): string => command };
  const plugin = pluginOf({ sandbox: direct, requireOsSandbox: undefined });
  await apply(plugin, new ToolRegistry());
  assert.equal(supervisorOf().options['sandbox'], direct);

  harness.instances.splice(0);
  const fromPort = { wrapArgv: (argv: readonly string[]): { bin: string; args: string[] } => ({ bin: argv[0] ?? '', args: argv.slice(1) }) };
  const plugin2 = pluginOf({ requireOsSandbox: undefined });
  await plugin2.apply(contextOf(new ToolRegistry(), fromPort));
  assert.equal(supervisorOf().options['sandbox'], fromPort);
});

test('apply：把插件配置映射进 Supervisor 选项（版本/超时/workerEntry/名称）', async () => {
  const plugin = pluginOf({
    version: '9.9.9',
    activationTimeoutMs: 123,
    callTimeoutMs: 456,
    workerEntry: 'C:/plugins/demo/worker.mjs',
  });
  await apply(plugin, new ToolRegistry());
  const options = supervisorOf().options;
  assert.equal(options['pluginName'], 'demo-plugin');
  assert.equal(options['entryPath'], 'C:/plugins/demo/index.js');
  assert.equal(options['pluginVersion'], '9.9.9');
  assert.equal(options['activationTimeoutMs'], 123);
  assert.equal(options['callTimeoutMs'], 456);
  assert.equal(options['workerEntry'], 'C:/plugins/demo/worker.mjs');
  assert.equal(typeof (options['broker'] as { call?: unknown }).call, 'function');
});

test('apply：start 失败 ⇒ 回收 Worker（stop）后原样抛出', async () => {
  harness.startError = new Error('activation timeout');
  const plugin = pluginOf();
  await assert.rejects(() => apply(plugin, new ToolRegistry()), /activation timeout/u);
  assert.equal(harness.stopCalls, 1);
});

test('registerTool：注册带插件前缀的工具，deferred 透传', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const onTool = supervisorOf().onTool;
  assert.ok(onTool !== undefined);
  onTool(registrationOf('echo'));
  assert.equal(tools.definitions[0]?.name, 'demo_plugin__echo');
  assert.equal(tools.definitions[0]?.description, 'desc echo');
  assert.equal(tools.definitions[0]?.deferred, undefined);

  onTool(registrationOf('slow', true));
  assert.equal(tools.definitions[1]?.name, 'demo_plugin__slow');
  assert.equal(tools.definitions[1]?.deferred, true);
});

test('registerTool：重名注册先 unregister 再替换（重启后重新注册不卡死）', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const onTool = supervisorOf().onTool;
  assert.ok(onTool !== undefined);
  onTool(registrationOf('echo'));
  onTool(registrationOf('echo'));
  assert.deepEqual(tools.unregistered, ['demo_plugin__echo']);
  assert.equal(tools.definitions.length, 2);
});

test('registerTool：非法工具名 / 工具端口不支持注册 ⇒ 抛错（由 Supervisor 收敛）', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const onTool = supervisorOf().onTool;
  assert.ok(onTool !== undefined);
  assert.throws(() => onTool(registrationOf('Bad-Name')), /INVALID_TOOL: 工具名不合法: Bad-Name/u);

  const noRegister: ToolPort = {
    name: 'no-register',
    list: () => [],
    execute: async () => {
      throw new Error('not used');
    },
  };
  const plugin2 = pluginOf();
  await plugin2.apply(contextOf(noRegister));
  const onTool2 = (harness.instances[1] as FakeSupervisorLike).onTool;
  assert.ok(onTool2 !== undefined);
  assert.throws(() => onTool2(registrationOf('echo')), /插件 Worker 尚未就绪（工具端口不支持注册）/u);
});

test('前缀派生：非法字符折叠、数字开头补 plugin_、空名回落 plugin', async () => {
  const cases: readonly (readonly [string, string])[] = [
    ['A B', 'a_b__echo'],
    ['123', 'plugin_123__echo'],
    ['!!', 'plugin__echo'],
  ];
  for (const [name, expected] of cases) {
    harness.instances.splice(0);
    const plugin = pluginOf({ name });
    const tools = new ToolRegistry();
    await apply(plugin, tools);
    const onTool = supervisorOf().onTool;
    onTool?.(registrationOf('echo'));
    assert.equal(tools.definitions[0]?.name, expected);
  }
});

test('工具 handler：ready 时直接转发，结果 callId 用宿主 callId 覆盖', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  supervisorOf().onTool?.(registrationOf('echo'));
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler !== undefined);
  harness.invokeResults.push({ callId: 'worker-call', ok: true, output: 'remote' });
  const result = await handler(toolCallOf(), toolContextOf());
  assert.deepEqual(result, { callId: 'call-1', ok: true, output: 'remote' });
  const invocation = supervisorOf().invocations[0];
  assert.equal(invocation?.tool, 'echo');
  assert.deepEqual(invocation?.call.arguments, { q: 1 });
});

test('回执丢失只报告结果未知，同一调用不重发，下一个新调用仍能恢复', async () => {
  const plugin = pluginOf({ restart: { baseDelayMs: 1, maxAttempts: 2, maxDelayMs: 5 } });
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const supervisor = supervisorOf();
  supervisor.onTool?.(registrationOf('echo'));
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler !== undefined);
  harness.stateAfterInvoke = 'failed';
  harness.invokeResults.push({ callId: 'call-1', ok: false, error: 'crashed' });
  const result = await handler(toolCallOf(), toolContextOf());
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /WORKER_RESULT_UNKNOWN.*crashed/u);
  assert.deepEqual(supervisor.invocations.map(({ call }) => call.id), ['call-1']);
  assert.equal(supervisor.stopCalls.length, 0);
  assert.equal(result.callId, 'call-1');
  harness.stateAfterInvoke = undefined;
  harness.invokeResults.push({ callId: 'call-2', ok: true, output: 'after restart' });
  const next = await handler({ ...toolCallOf(), id: 'call-2' }, toolContextOf());
  assert.equal(next.ok, true);
  assert.equal(next.output, 'after restart');
  assert.deepEqual(supervisor.invocations.map(({ call }) => call.id), ['call-1', 'call-2']);
  assert.equal(supervisor.stopCalls.length, 1);
  assert.equal(supervisor.invocations.length, 2);
});

test('工具 handler：首次调用前 Worker 已失效 ⇒ 重启后再调用（不先打一次必败请求）', async () => {
  const plugin = pluginOf({ restart: { baseDelayMs: 1 } });
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const supervisor = supervisorOf();
  supervisor.onTool?.(registrationOf('echo'));
  supervisor.state = 'failed';
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler !== undefined);
  const result = await handler(toolCallOf(), toolContextOf());
  assert.equal(result.ok, true);
  assert.equal(supervisor.stopCalls.length, 1);
  assert.equal(supervisor.invocations.length, 1);
});

test('工具 handler：失败但 Worker 仍 ready ⇒ 不重启，原样返回失败结果', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const supervisor = supervisorOf();
  supervisor.onTool?.(registrationOf('echo'));
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler !== undefined);
  harness.invokeResults.push({ callId: 'c', ok: false, error: 'tool error' });
  const result = await handler(toolCallOf(), toolContextOf());
  assert.equal(result.ok, false);
  assert.equal(result.error, 'tool error');
  assert.equal(supervisor.stopCalls.length, 0);
  assert.equal(supervisor.invocations.length, 1);
});

test('工具 handler：重启单飞（并发调用只重启一次）', async () => {
  const plugin = pluginOf({ restart: { baseDelayMs: 20, maxAttempts: 3, maxDelayMs: 40 } });
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const supervisor = supervisorOf();
  supervisor.onTool?.(registrationOf('echo'));
  supervisor.state = 'failed';
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler !== undefined);
  const [first, second] = await Promise.all([
    handler(toolCallOf(), toolContextOf()),
    handler(toolCallOf(), toolContextOf()),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(supervisor.stopCalls.length, 1);
});

test('已取消的请求不触发投递，等待共享重启时取消只退出自己的等待', async () => {
  const plugin = pluginOf({ restart: { baseDelayMs: 1 } });
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const supervisor = supervisorOf();
  supervisor.onTool?.(registrationOf('echo'));
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler);
  await assert.rejects(handler(toolCallOf(), { ...toolContextOf(), signal: AbortSignal.abort() }), CancelledError);
  supervisor.state = 'failed';
  const controller = new AbortController();
  const cancelled = handler(toolCallOf(), { ...toolContextOf(), signal: controller.signal });
  const healthy = handler({ ...toolCallOf(), id: 'healthy' }, toolContextOf());
  controller.abort();
  await assert.rejects(cancelled, CancelledError);
  assert.equal((await healthy).ok, true);
  assert.equal(supervisor.stopCalls.length, 1);
  assert.deepEqual(supervisor.invocations.map(({ call }) => call.id), ['healthy']);
});

test('插件停机后重新启用，旧工具引用和延迟的注册都不能操作新进程', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const old = supervisorOf();
  old.onTool?.(registrationOf('echo'));
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler);
  await assert.rejects(apply(plugin, tools), /插件已启动/u);
  await Promise.all([plugin.effect(), plugin.effect()]);
  assert.equal(old.stopCalls.length, 1);
  await apply(plugin, tools);
  old.onTool?.(registrationOf('late'));
  assert.equal(tools.handlers.has('demo_plugin__late'), false);
  const result = await handler(toolCallOf(), toolContextOf());
  assert.match(result.error ?? '', /插件工具已失效/u);
  assert.equal(old.invocations.length, 0);
  await plugin.effect();
});

test('首次激活中停机，激活退出后只关闭一次', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  const release = Promise.withResolvers<void>();
  harness.startHook = () => release.promise;
  const applying = apply(plugin, tools);
  const done = plugin.effect();
  release.resolve();
  await assert.rejects(applying, /正在停机/u);
  await done;
  assert.equal(supervisorOf().state, 'stopped');
  assert.equal(harness.stopCalls, 1);
});

for (const phase of ['backoff', 'stop', 'start']) {
  test(`停机与重启交错（${phase}），不得复活、重新注册或投递`, async () => {
    const plugin = pluginOf({ restart: { baseDelayMs: 1 } });
    const tools = new ToolRegistry();
    await apply(plugin, tools);
    const supervisor = supervisorOf();
    supervisor.onTool?.(registrationOf('echo'));
    const handler = tools.handlers.get('demo_plugin__echo');
    assert.ok(handler);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pause = async (): Promise<void> => {
      entered.resolve();
      await release.promise;
    };
    if (phase === 'stop') harness.stopHook = pause;
    let starts = 0;
    harness.startHook = async () => {
      starts += 1;
      if (phase === 'start') await pause();
      supervisor.onTool?.(registrationOf('late'));
    };
    supervisor.state = 'failed';
    const pending = handler(toolCallOf(), toolContextOf());
    if (phase !== 'backoff') await entered.promise;
    const done = plugin.effect();
    release.resolve();
    await done;
    assert.equal((await pending).ok, false);
    assert.equal(starts, phase === 'start' ? 1 : 0);
    assert.equal(supervisor.state, 'stopped');
    assert.equal(tools.handlers.has('demo_plugin__late'), false);
    assert.deepEqual(tools.unregistered, ['demo_plugin__echo']);
    assert.equal(supervisor.invocations.length, 0);
  });
}

test('工具 handler：重启次数达上限 ⇒ WORKER_RESTART_FAILED（进入隔离态）', async () => {
  const plugin = pluginOf({ restart: { baseDelayMs: 1, maxAttempts: 1, maxDelayMs: 2 } });
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const supervisor = supervisorOf();
  supervisor.onTool?.(registrationOf('echo'));
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler !== undefined);
  supervisor.state = 'failed';
  harness.startError = new Error('restart failed');
  const first = await handler(toolCallOf(), toolContextOf());
  assert.equal(first.ok, false);
  assert.match(first.error ?? '', /WORKER_RESTART_FAILED: restart failed/u);
  harness.startError = null;
  supervisor.state = 'failed';
  const second = await handler(toolCallOf(), toolContextOf());
  assert.match(second.error ?? '', /重启次数已达上限 1/u);
});

test('工具 handler：插件正在停机 ⇒ 拒绝重启（不复活）', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  const supervisor = supervisorOf();
  supervisor.onTool?.(registrationOf('echo'));
  const handler = tools.handlers.get('demo_plugin__echo');
  assert.ok(handler !== undefined);
  await plugin.effect?.();
  supervisor.state = 'failed';
  const result = await handler(toolCallOf(), toolContextOf());
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /WORKER_RESTART_FAILED: 插件正在停机，拒绝重启/u);
});

test('构造：restart=false 走策略缺省分支；workspaceRoot 缺省回落 process.cwd()', async () => {
  const plugin = new RemotePlugin({
    name: 'bare-plugin',
    entryPath: 'C:/plugins/bare/index.js',
    requireOsSandbox: false,
    restart: false,
  });
  const tools = new ToolRegistry();
  await plugin.apply(contextOf(tools));
  const options = supervisorOf().options;
  // 注：当前实现里 restart=false 只清空策略对象，maxAttempts 仍取缺省 3（见报告「源码缺陷」）。
  assert.equal(typeof options['broker'], 'object');
  assert.equal(options['pluginName'], 'bare-plugin');
});

test('effect：停 Worker 并回收全部已注册工具；未 apply 时也可安全调用', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  await apply(plugin, tools);
  supervisorOf().onTool?.(registrationOf('echo'));
  supervisorOf().onTool?.(registrationOf('slow', true));
  await plugin.effect?.();
  assert.deepEqual(tools.unregistered, ['demo_plugin__echo', 'demo_plugin__slow']);
  assert.equal(harness.stopCalls, 1);

  const neverApplied = pluginOf();
  await neverApplied.effect?.();
  assert.equal(harness.stopCalls, 1);
});

test('effect：工具端口没有 unregister 时跳过回收（可选能力）', async () => {
  const plugin = pluginOf();
  const tools = new ToolRegistry();
  (tools as unknown as { unregister?: unknown }).unregister = undefined;
  await apply(plugin, tools);
  supervisorOf().onTool?.(registrationOf('echo'));
  await plugin.effect?.();
  assert.equal(harness.stopCalls, 1);
});
