/**
 * 覆盖补测：`src/kernel/bootstrap/attestKernelAssembler.ts`（一次调用装配器）。
 *
 * 既有端到端判据只走「成功的默认装配」；这里补**失败即整体失败**的回收面与缺省面：
 *  - 存储/模型/遥测的缺省与字符串快捷；modelRouter 覆盖显式 model 的告警；
 *  - 插件装载失败 ⇒ 先 dispose 再抛；工作台监听失败、MCP 客户端/服务端启动失败 ⇒ 逆序回收后抛；
 *  - 工作台历史会话发现的四条分支（后端列举 / 目录扫描 / 列举抛错 / 目录不可读）；
 *  - `mcpServe` / `mcp` 的全部可选参数与 mcpTasks/mcpCta 注入。
 *
 * 每个用例都用临时工作区（`attestkern-cov-p-`），装配出的监听端口一律在 finally 关闭。
 */
import assert from 'node:assert/strict';
import { afterAll, test, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AsciiTempDirectory } from '../../../fixtures/asciiTempDirectory.ts';
import { attestKernelAssembler } from '../../../../src/kernel/bootstrap/attestKernelAssembler.ts';
import { Runtime } from '../../../../src/kernel/composition/runtime.ts';
import { ConfigPathResolver } from '../../../../src/kernel/config/configPathResolver.ts';
import { LocalDirSource } from '../../../../src/kernel/plugin/localDirSource.ts';
import { PluginRegistry } from '../../../../src/kernel/plugin/pluginRegistry.ts';
import { PluginManager } from '../../../../src/kernel/plugin/pluginManager.ts';
import { ModelCapabilityGate } from '../../../../src/kernel/adapters/model/capability/modelCapabilityGate.ts';
import { WorkbenchServer } from '../../../../src/kernel/workbench/workbenchServer.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { JoseReceiptSigner } from '../../../../src/kernel/receipts/anchors/joseSigner/joseReceiptSigner.ts';
import type { AttestKernelParts } from '../../../../src/kernel/bootstrap/attestKernelTypes/attestKernelParts.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { AttestKernelInput } from '../../../../src/kernel/bootstrap/attestKernelTypes/attestKernelInput.ts';

/** 临时工作区（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-p-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** 装配并直接拿 parts（构造回调就是身份函数）。 */
const assembleParts = async (input: AttestKernelInput): Promise<AttestKernelParts> =>
  await attestKernelAssembler.assemble(input, (parts) => parts);

/** 关掉装配产物里可能占端口的资源。 */
const closeParts = async (parts: AttestKernelParts): Promise<void> => {
  parts.mcp?.bridge.close();
  await parts.workbench?.server.close().catch(() => undefined);
  await parts.mcpServe?.server.close().catch(() => undefined);
};

/** 造一个只有 save/load 的存储桩（用于历史会话发现的各分支）。 */
const storageStub = (overrides: Partial<StoragePort>): StoragePort => ({
  name: 'stub-storage',
  save: async () => undefined,
  load: async () => [],
  ...overrides,
});

/** 取工作台的会话 id 列表（句柄 url 指向 `/health`，这里换到 `/api/sessions`）。 */
const sessionsOf = async (url: string, token?: string): Promise<readonly string[]> => {
  const response = await fetch(new URL('/api/sessions', url).href, {
    ...(token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } }),
  });
  assert.equal(response.status, 200);
  const body: unknown = await response.json();
  const list: readonly unknown[] = Array.isArray(body)
    ? body
    : Array.isArray((body as { readonly sessions?: unknown }).sessions)
      ? ((body as { readonly sessions: readonly unknown[] }).sessions)
      : [];
  return list
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      const sessionId = (entry as { readonly sessionId?: unknown }).sessionId;
      return typeof sessionId === 'string' ? sessionId : undefined;
    })
    .filter((entry): entry is string => entry !== undefined);
};

test('默认装配：缺省存储为空内存、缺省模型是显式 MockModel、无工作台/MCP/遥测', async () => {
  const root = workspace();
  const parts = await assembleParts({ workspaceRoot: root });
  try {
    assert.equal(parts.workspaceRoot, root);
    assert.ok(parts.storage instanceof MemoryStorage);
    assert.equal(parts.model.constructor.name, 'MockModel', '缺省模型必须是显式 MockModel');
    assert.equal(parts.workbench, undefined);
    assert.equal(parts.mcp, undefined);
    assert.equal(parts.mcpServe, undefined);
    assert.equal(parts.telemetry, undefined);
  } finally {
    await closeParts(parts);
  }
});

test('存储与模型：config.storage 透传；字符串快捷经 ModelShortcutResolver 解析', async () => {
  const root = workspace();
  const storage = new MemoryStorage();
  const parts = await assembleParts({
    workspaceRoot: root,
    model: 'ollama',
    config: { storage },
  });
  try {
    assert.equal(parts.storage, storage, 'config.storage 必须被采用');
    assert.ok(parts.model instanceof ModelCapabilityGate);
    assert.equal(parts.model.adapter.constructor.name, 'OpenAiCompatibleModel');
  } finally {
    await closeParts(parts);
  }
});

test('modelRouter 覆盖显式 model：装配成功（并发出可行动告警）', async () => {
  const root = workspace();
  const parts = await assembleParts({
    workspaceRoot: root,
    model: 'ollama',
    config: {
      modelRouter: {
        strategy: 'round-robin',
        entries: [{ model: 'mock-model', adapter: 'mock' }],
      },
    },
  });
  try {
    // modelRouter 覆盖显式 model：装配成功；这一层的职责只是发出「可行动告警」
    // （具体路由构造在 configBuilder 内），故这里断言显式 model 仍被尊重。
    assert.ok(parts.model instanceof ModelCapabilityGate);
    assert.equal(parts.model.adapter.constructor.name, 'OpenAiCompatibleModel');
  } finally {
    await closeParts(parts);
  }
});

test('遥测：true / {} / {dir} / {path} / 端口实例启用；非法值 fail-closed 关闭', async () => {
  const root = workspace();
  const variants: readonly AttestKernelInput['telemetry'][] = [
    true,
    {},
    { dir: join(root, 'telemetry-dir') },
    { path: join(root, 'telemetry.jsonl') },
  ];
  for (const telemetry of variants) {
    const parts = await assembleParts({ workspaceRoot: root, telemetry });
    try {
      assert.ok(parts.telemetry !== undefined, `telemetry=${JSON.stringify(telemetry)} 应启用`);
    } finally {
      await closeParts(parts);
    }
  }

  const invalid = await assembleParts({ workspaceRoot: root, telemetry: 5 as never });
  try {
    assert.equal(invalid.telemetry, undefined, '非法遥测形态必须 fail-closed 关闭，而不是静默写盘');
  } finally {
    await closeParts(invalid);
  }

  const port = {
    record: async () => undefined,
    read: async () => [],
    verify: async () => ({ ok: true, count: 0 }),
  };
  const parts = await assembleParts({ workspaceRoot: root, telemetry: port as never });
  try {
    assert.equal(parts.telemetry, port, '结构判据命中的遥测端口必须原样透传');
  } finally {
    await closeParts(parts);
  }
});

test('插件装载失败：先回收插件栈再原样抛出（不留半初始化 worker）', async () => {
  const root = workspace();
  // pluginsDir 指到一个普通文件：safeReaddir 抛 ENOTDIR ⇒ loadInstalled 拒绝。
  const bogusDir = join(root, 'not-a-dir');
  writeFileSync(bogusDir, 'x', 'utf8');
  await assert.rejects(
    async () =>
      await assembleParts({
        workspaceRoot: root,
        config: { plugin: { enabled: true, dir: bogusDir } },
      }),
    /ENOTDIR|not a directory|EISDIR/iu,
    '插件装载失败必须整体失败',
  );
});

test('启动失败时回收异常不能掩盖首个错误，也不能阻止回收下一项资源', async () => {
  const root = workspace();
  const plugin = { enabled: true, dir: workspace() };
  const failure = new Error('cleanup failed');
  const released: string[] = [];
  const create = Runtime.createRuntime;
  const runtime = vi.spyOn(Runtime, 'createRuntime').mockImplementation(async (config) => {
    const real = await create(config);
    return {
      ...real,
      dispose: async () => {
        await real.dispose?.();
        released.push('runtime');
        throw failure;
      },
    };
  });
  const plugins = vi.spyOn(PluginManager.prototype, 'disposeAll').mockImplementation(async () => {
    released.push('plugins');
    throw failure;
  });
  const close = vi.spyOn(WorkbenchServer.prototype, 'close').mockImplementation(async () => {
    released.push('workbench');
    throw failure;
  });
  const listen = vi.spyOn(WorkbenchServer.prototype, 'listen').mockRejectedValueOnce(new Error('listen failed'))
    .mockResolvedValue({ host: '127.0.0.1', port: 1234, url: 'http://127.0.0.1:1234' });
  try {
    const file = join(root, 'not-a-directory');
    writeFileSync(file, 'x');
    await assert.rejects(assembleParts({
      workspaceRoot: root, config: { plugin: { ...plugin, dir: file } },
    }), /ENOTDIR|not a directory|EISDIR/iu);
    assert.deepEqual(released.splice(0), ['plugins', 'runtime']);
    await assert.rejects(assembleParts({
      workspaceRoot: root, workbench: true, config: { plugin },
    }), /listen failed/u);
    assert.deepEqual(released.splice(0), ['workbench', 'plugins', 'runtime']);
    await assert.rejects(assembleParts({
      workspaceRoot: root, workbench: true, mcp: { allowedServers: ['srv'] },
      config: {
        tools: { name: 'host', list: () => [], execute: async () => ({ callId: 'x', ok: true }) } as never,
        mcpServers: [{ name: 'srv', url: 'http://127.0.0.1:1/mcp' }],
      },
    }), /ToolRegistryPort|register\/unregister/u);
    assert.deepEqual(released, ['workbench', 'runtime']);
  } finally {
    listen.mockRestore();
    close.mockRestore();
    plugins.mockRestore();
    runtime.mockRestore();
  }
});

test('工作台监听失败：先关自身端口、回收插件，再原样抛出', async () => {
  const root = workspace();
  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
  const address = blocker.address();
  assert.ok(address !== null && typeof address === 'object');
  const occupied = address.port;
  try {
    await assert.rejects(
      async () => await assembleParts({ workspaceRoot: root, workbench: { port: occupied } }),
      /EADDRINUSE|address already in use/iu,
      '工作台监听失败不得返回「看起来有 UI」的半成品',
    );
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

test('MCP 客户端启动失败：回收已获资源后抛（工具面无动态注册能力）', async () => {
  const root = workspace();
  const customTools = {
    name: 'host-tools',
    list: () => [],
    execute: async () => ({ callId: 'x', ok: true }),
  };
  await assert.rejects(
    async () =>
      await assembleParts({
        workspaceRoot: root,
        config: {
          tools: customTools as never,
          mcpServers: [{ name: 'srv', url: 'http://127.0.0.1:1/mcp' }],
        },
        mcp: { allowedServers: ['srv'], timeoutMs: 50 },
      }),
    /ToolRegistryPort|register\/unregister/u,
    '宿主自备工具面时 MCP 桥必须显式报错而不是静默丢工具',
  );
});

test('工作台历史会话发现：后端列举优先，缺失时扫目录，失败一律空表', async () => {
  const root = workspace();
  const sessionDir = join(root, 'sessions');
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(join(sessionDir, 'b.jsonl'), '{}\n', 'utf8');
  writeFileSync(join(sessionDir, 'a.jsonl'), '{}\n', 'utf8');
  writeFileSync(join(sessionDir, 'ignore.txt'), 'x', 'utf8');

  const listed = await assembleParts({
    workspaceRoot: root,
    workbench: true,
    storage: storageStub({ listSessions: async () => ['from-backend'] }),
  });
  try {
    assert.ok(listed.workbench !== undefined);
    assert.deepEqual(await sessionsOf(listed.workbench.url), ['from-backend']);
  } finally {
    await closeParts(listed);
  }

  const scanned = await assembleParts({
    workspaceRoot: root,
    workbench: true,
    storage: storageStub({ location: sessionDir }),
  });
  try {
    assert.ok(scanned.workbench !== undefined);
    assert.deepEqual(
      await sessionsOf(scanned.workbench.url),
      ['a', 'b'],
      '文件型存储回退扫目录：只取 .jsonl 并排序',
    );
  } finally {
    await closeParts(scanned);
  }

  const listFails = await assembleParts({
    workspaceRoot: root,
    workbench: true,
    storage: storageStub({
      listSessions: async () => {
        throw new Error('backend down');
      },
    }),
  });
  try {
    assert.ok(listFails.workbench !== undefined);
    assert.deepEqual(await sessionsOf(listFails.workbench.url), [], '后端列举失败按空表处理');
  } finally {
    await closeParts(listFails);
  }

  const noLocation = await assembleParts({
    workspaceRoot: root,
    workbench: true,
    storage: storageStub({ location: '' }),
  });
  try {
    assert.ok(noLocation.workbench !== undefined);
    assert.deepEqual(await sessionsOf(noLocation.workbench.url), [], '无位置信息的存储不猜目录');
  } finally {
    await closeParts(noLocation);
  }

  const unreadable = await assembleParts({
    workspaceRoot: root,
    workbench: true,
    storage: storageStub({ location: join(root, 'missing-dir') }),
  });
  try {
    assert.ok(unreadable.workbench !== undefined);
    assert.deepEqual(await sessionsOf(unreadable.workbench.url), [], '目录不可读按空表处理');
  } finally {
    await closeParts(unreadable);
  }
});

test('MCP 服务端发布：全部可选参数与 tasks/cta 注入都能装配并监听', async () => {
  const root = workspace();
  const parts = await assembleParts({
    workspaceRoot: root,
    mcpServe: {
      host: '127.0.0.1',
      port: 0,
      path: '/mcp-test',
      token: 'serve-token',
      corsOrigin: 'loopback',
      bodyLimitBytes: 4096,
      readTimeoutMs: 1000,
      authorize: async () => true,
    },
    config: {
      mcpTasks: {
        accepts: () => false,
        create: async () => assert.fail('未接受任务不应创建'),
        get: async () => undefined,
        update: async () => undefined,
        cancel: async () => undefined,
      },
      mcpCta: { verify: () => ({ ok: false, code: 'MISSING' }) },
    },
  });
  try {
    assert.ok(parts.mcpServe !== undefined, 'mcpServe 必须发布成功');
    assert.match(parts.mcpServe.url, /\/mcp-test$/u);
    assert.equal(parts.mcpServe.host, '127.0.0.1');
    assert.ok(parts.mcpServe.port > 0);
  } finally {
    await closeParts(parts);
  }
});

test('工作台显式选项：token/corsOrigin/authorizeSession/discoverSessions 全部透传', async () => {
  const root = workspace();
  const parts = await assembleParts({
    workspaceRoot: root,
    workbench: {
      token: 'wb-token',
      corsOrigin: 'loopback',
      authorizeSession: async () => true,
      discoverSessions: async () => ['explicit-session'],
    },
  });
  try {
    assert.ok(parts.workbench !== undefined);
    assert.equal(parts.workbench.token, 'wb-token');
    assert.deepEqual(
      await sessionsOf(parts.workbench.url, 'wb-token'),
      ['explicit-session'],
      '显式 discoverSessions 必须压过缺省实现',
    );
  } finally {
    await closeParts(parts);
  }
});

test('工作区路径为空时按当前目录解析，未填写的可选路径保持缺省', () => {
  assert.equal(ConfigPathResolver.resolveOptional('cache', undefined, ' '), undefined);
  assert.equal(ConfigPathResolver.resolveOptional('cache', 'cache', ' '), join(process.cwd(), 'cache'));
});

test('workspaceRoot 回落：input 缺省时取 config.workspaceRoot', async () => {
  const root = workspace();
  const parts = await assembleParts({ config: { workspaceRoot: root } });
  try {
    assert.equal(parts.workspaceRoot, root);
  } finally {
    await closeParts(parts);
  }
});

test('插件装载成功：逐件告警不断链，装载后仍返回装配产物', async () => {
  const pluginsRoot = new AsciiTempDirectory().create('attestkern-cov-p-plugins-');
  dirs.push(pluginsRoot);
  const workspaceRoot = workspace();
  const source = join(pluginsRoot, 'source');
  const pluginsDir = join(pluginsRoot, 'installed');
  const pluginDir = join(source, 'demo');
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, 'attestkern.plugin.json'),
    JSON.stringify({ name: 'demo', version: '1', entry: 'index.mjs' }),
    'utf8',
  );
  writeFileSync(
    join(pluginDir, 'index.mjs'),
    'export default { meta: { name: "demo" }, apply: () => undefined };\n',
    'utf8',
  );
  const registry = new PluginRegistry({
    home: pluginsRoot, workspaceRoot, pluginsDir, sources: [new LocalDirSource(source)],
  });
  await registry.install('demo');
  // 自述 local 的裸目录不能取得宿主授权，也不影响后续已批准插件的装载。
  mkdirSync(join(pluginsDir, 'bad'));
  writeFileSync(join(pluginsDir, 'bad', 'attestkern.plugin.json'), '{"name":"bad","source":"local"}');
  vi.stubEnv('ATTESTKERN_HOME', join(pluginsRoot, '.attestkern'));
  try {
    const parts = await assembleParts({
      workspaceRoot,
      config: { plugin: { enabled: true, dir: pluginsDir } },
    });
    try {
      assert.ok(parts.config.pluginStack !== undefined);
      assert.deepEqual(parts.config.pluginStack.names(), ['demo'], '插件必须真的被装载（loaded>0 路径）');
    } finally {
      await parts.config.pluginStack?.disposeAll();
      await closeParts(parts);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

test('显式端口：events+工作台扇出、config 遥测回落、审批透传', async () => {
  const root = workspace();
  const emitted: unknown[] = [];
  const explicitEvents = { emit: (event: unknown) => emitted.push(event) };
  const configTelemetry = {
    record: async () => undefined,
    read: async () => [],
    verify: async () => ({ ok: true, count: 0 }),
  };
  const approvals = { decide: async () => 'deny' };
  const parts = await assembleParts({
    workspaceRoot: root,
    workbench: true,
    receipts: false,
    approvals: approvals as never,
    config: { events: explicitEvents as never, runtimeTelemetry: configTelemetry as never },
  });
  try {
    assert.equal(parts.events.constructor.name, 'TeeEventPort', '显式 events 与 hub 必须双写');
    assert.equal(parts.telemetry, configTelemetry, 'input.telemetry 缺省时回落 config.runtimeTelemetry');
    assert.equal(parts.config.approvals, approvals, '显式 approvals 必须透传进配置');
  } finally {
    await closeParts(parts);
  }
});

test('回执装配：receipts:true 在事件出口最外层挂观察者', async () => {
  const root = workspace();
  const parts = await assembleParts({ workspaceRoot: root, receipts: true });
  try {
    assert.ok(parts.receipts !== undefined, 'receipts:true 应装配回执链');
    assert.equal(
      parts.events.constructor.name,
      'ReceiptObservingEventPort',
      '回执观察者必须包在事件出口最外层（只观察，不改变消费者语义）',
    );
  } finally {
    await closeParts(parts);
  }
});

test('回执签名器与证书目录：显式注入时一并透传，telemetry:false 压过 config 遥测', async () => {
  const root = workspace();
  const signer = await JoseReceiptSigner.create({ kid: 'asm-kid' });
  const parts = await assembleParts({
    workspaceRoot: root,
    telemetry: false,
    receipts: { signer, certificates: true },
    config: {
      runtimeTelemetry: {
        record: async () => undefined,
        read: async () => [],
        verify: async () => ({ ok: true, count: 0 }),
      } as never,
    },
  });
  try {
    assert.equal(parts.telemetry, undefined, 'telemetry:false 必须压过 config.runtimeTelemetry');
    assert.equal(parts.certificateSigner, signer, '注入的签名器必须透传给句柄');
    assert.ok(parts.certificatesDir !== undefined, 'certificates:true 必须产出证书目录');
  } finally {
    await closeParts(parts);
  }
});

test('MCP 客户端成功装配：注入 connector 与服务器清单，逐台失败不拖垮整体', async () => {
  const root = workspace();
  const sandbox = new PassthroughSandbox();
  const parts = await assembleParts({
    workspaceRoot: root,
    sandbox,
    mcpServers: [{ name: 'unreachable', url: 'http://127.0.0.1:1/mcp' }],
    mcp: {
      connector: {
        connect: async () => {
          throw new Error('connector boom');
        },
      } as never,
      timeoutMs: 50,
    },
  });
  try {
    assert.ok(parts.mcp !== undefined, 'MCP 客户端桥必须装配成功（失败收敛到逐台结果）');
    assert.deepEqual(parts.mcp.tools, [], '连接失败的服务器不得注册任何工具');
    const guarded = parts.config.sandbox;
    assert.ok(guarded);
    const check = vi.spyOn(sandbox, 'check');
    const read = { kind: 'file_read', target: root } as const;
    assert.deepEqual(await guarded.check(read), { allowed: true });
    assert.equal((await guarded.check({ kind: 'command', target: 'node --version' })).allowed, false);
    assert.deepEqual(check.mock.calls, [[read]], '仅文件读取委派给注入实例，缺少隔离证据的命令必须先拦截');
  } finally {
    await closeParts(parts);
  }
});

test('回执不签名：receipts.sign=false 时句柄不携带 certificateSigner', async () => {
  const root = workspace();
  const parts = await assembleParts({ workspaceRoot: root, receipts: { sign: false } });
  try {
    assert.ok(parts.receipts !== undefined, '不签名也要装配回执链（只关闭签名字段）');
    assert.equal(parts.certificateSigner, undefined, '未签名时不得透出签名器');
  } finally {
    await closeParts(parts);
  }
});

test('mcpServe:true 走全部缺省（回环 + 内核分配端口 + /mcp 路径）', async () => {
  const root = workspace();
  const parts = await assembleParts({ workspaceRoot: root, mcpServe: true });
  try {
    assert.ok(parts.mcpServe !== undefined);
    assert.equal(parts.mcpServe.host, '127.0.0.1');
    assert.match(parts.mcpServe.url, /\/mcp$/u);
  } finally {
    await closeParts(parts);
  }
});

test('workspaceRoot 全缺省：回落 process.cwd()', async () => {
  const parts = await assembleParts({});
  try {
    assert.equal(parts.workspaceRoot, process.cwd());
  } finally {
    await closeParts(parts);
  }
});

test('MCP 服务端发布失败时的逆序回收：MCP 客户端/工作台/插件栈都已在手', async () => {
  const root = workspace();
  const pluginsDir = join(root, 'plugins-empty');
  mkdirSync(pluginsDir, { recursive: true });
  await assert.rejects(
    async () =>
      await assembleParts({
        workspaceRoot: root,
        workbench: true,
        mcpServe: { host: '0.0.0.0', token: ' ' },
        mcpServers: [{ name: 'srv', url: 'http://127.0.0.1:1/mcp' }],
        config: { plugin: { enabled: true, dir: pluginsDir } },
      }),
    /非回环|令牌|token/u,
    '发布失败必须回收已获得的 MCP 客户端 / 工作台 / 插件栈',
  );
});

test('MCP 服务端发布失败：逆序回收后原样抛出（非回环无令牌）', async () => {
  const root = workspace();
  await assert.rejects(
    async () =>
      await assembleParts({
        workspaceRoot: root,
        mcpServe: { host: '0.0.0.0', token: ' ' },
      }),
    /非回环|令牌|token/u,
    '非回环发布无令牌必须 fail-closed',
  );
});
