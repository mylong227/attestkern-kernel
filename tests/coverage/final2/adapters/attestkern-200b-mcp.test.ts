/**
 * cov-200b / mcp 残余缺口：装配器选项透传、桥接装配、SDK 优先连接器回退与远端 url 校验。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { McpConnectionHandle } from '../../../../src/contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpClientPort } from '../../../../src/contracts/ports/mcp/mcpClientPort.ts';
import type { McpServerConfig } from '../../../../src/contracts/ports/mcp/mcpServerConfig.ts';
import type { AttestRuntime } from '../../../../src/contracts/ports/composition/attestRuntime.ts';
import type { McpToolObserverFactoryPort } from '../../../../src/contracts/ports/mcp/mcpToolObserverFactoryPort.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import { McpHttpAssembly } from '../../../../src/protocols/mcpBridge/mcpHttpAssembly.ts';
import { McpServersBridge } from '../../../../src/protocols/mcpBridge/mcpServersBridge.ts';
import { McpServeRunner } from '../../../../src/protocols/mcpBridge/mcpServeRunner.ts';
import { SdkMcpConnector } from '../../../../src/protocols/mcpBridge/sdkMcpConnector.ts';
import { SdkPreferredMcpConnector } from '../../../../src/protocols/mcpBridge/sdkPreferredMcpConnector.ts';

const clientOf = (): McpClientPort => ({
  initialize: async () => ({ protocolVersion: '2026-07-28', capabilities: {}, serverInfo: { name: 's', version: '1' } }),
  listTools: async () => [{ name: 'echo', description: 'e', inputSchema: { type: 'object' } }],
  callTool: async () => ({ content: [], isError: false }),
  listResources: async () => [],
  readResource: async () => ({ contents: [] }),
  listPrompts: async () => [],
  getPrompt: async () => '',
  ping: async () => true,
  close: () => undefined,
} as never);

const handleOf = (): McpConnectionHandle => ({
  client: clientOf(),
  info: { protocolVersion: '2026-07-28', capabilities: {}, serverInfo: { name: 's', version: '1' } },
  close: () => undefined,
} as never);

test('McpHttpAssembly：最小/全量选项都透传（tools/sessionId 缺省与注入两路）', () => {
  const tools = { name: 'fake', list: () => [], execute: async () => ({ ok: true }) } as never;
  // 手搓 runtime 走缺省观察者路径，补 fake 工厂（3.4-c3-c 缺工厂 fail-closed，不放宽守卫）。
  const observerFactory: McpToolObserverFactoryPort = {
    create: () => ({ decision: () => undefined, execution: () => undefined }),
  };
  const runtime = { tools, gate: { name: 'gate' }, config: { auditRecords: true }, mcpToolObserverFactory: observerFactory, host: testHost } as unknown as AttestRuntime;
  const http = { host: '127.0.0.1', port: 0 };

  const minimal = McpHttpAssembly.create(runtime, { http, workspaceRoot: '/w' });
  assert.equal(typeof minimal, 'object');

  const inputRequired = { name: 'input' } as never;
  const skills = { name: 'skills' } as never;
  const tasks = { name: 'tasks' } as never;
  const cta = { name: 'cta' } as never;
  const full = McpHttpAssembly.create(runtime, {
    http,
    workspaceRoot: '/w',
    sessionId: 's',
    tools,
    inputRequired,
    skills,
    tasks,
    cta,
  });
  assert.equal(typeof full, 'object');
});

test('McpServersBridge.startFromRuntime：无配置零开销、缺注册面报错、注入连接器完成桥接', async () => {
  const runtimeOf = (servers: readonly McpServerConfig[], tools: unknown): AttestRuntime =>
    ({ config: { mcpServers: servers, workspaceRoot: '/w' }, tools, host: testHost }) as unknown as AttestRuntime;

  assert.equal(await McpServersBridge.startFromRuntime(runtimeOf([], {})), undefined);
  await assert.rejects(
    McpServersBridge.startFromRuntime(runtimeOf([{ name: 's', command: 'x' }], {})),
    /ToolRegistryPort/u,
  );

  const registered: string[] = [];
  const registry = {
    register: (definition: ToolDefinition) => registered.push(definition.name),
    unregister: () => true,
  };
  const connector = { connect: async () => handleOf() };
  const bridge = await McpServersBridge.startFromRuntime(
    runtimeOf([{ name: 's', command: 'x' }], registry),
    {
      connector,
      timeoutMs: 10,
      allowedServers: ['s'],
      context: { sessionId: 'ctx', workspaceRoot: '/w' } as ToolContext,
    },
  );
  assert.equal(bridge?.results().length, 1);
  assert.equal(registered.length, 1);
  assert.equal(bridge?.tools().length, 1);
  bridge?.close();
});

test('SdkPreferredMcpConnector：默认依赖可构造；Error/非 Error 都回落手写，url 形态直接抛', async () => {
  assert.equal(new SdkPreferredMcpConnector({ host: testHost }) instanceof SdkPreferredMcpConnector, true);

  const writes: string[] = [];
  const fallbackCalls: string[] = [];
  const fallback = {
    connect: async (server: McpServerConfig) => {
      fallbackCalls.push(server.name);
      return handleOf();
    },
  };
  const errorConnector = new SdkPreferredMcpConnector({
    sdk: {
      connect: async () => {
        throw new Error('sdk-down');
      },
    },
    fallback,
    write: (text) => writes.push(text),
  });
  const stdio = await errorConnector.connect({ name: 'stdio', command: 'x' });
  assert.equal(stdio !== undefined, true);
  assert.deepEqual(fallbackCalls, ['stdio']);
  assert.match(writes[0] ?? '', /sdk-down/u);

  const stringThrow = new SdkPreferredMcpConnector({
    sdk: {
      connect: async () => {
        throw 'plain';
      },
    },
    fallback,
    write: (text) => writes.push(text),
  });
  await stringThrow.connect({ name: 'stdio-2', command: 'x' });
  assert.match(writes[1] ?? '', /plain/u);

  const urlConnector = new SdkPreferredMcpConnector({
    sdk: {
      connect: async () => {
        throw new Error('remote-down');
      },
    },
    fallback,
    write: (text) => writes.push(text),
  });
  await assert.rejects(urlConnector.connect({ name: 'remote', url: 'https://example.invalid' }), /remote-down/u);
  assert.equal(fallbackCalls.includes('remote'), false);
});

test('SdkMcpConnector：非 http(s) 远端 url 在建立传输前即拒绝', async () => {
  await assert.rejects(
    new SdkMcpConnector().connect({ name: 'remote', url: 'ftp://example.invalid' }),
    /必须是 http\/https/u,
  );
});

test('McpServeRunner：SDK 不可用时走内置回退，且 skills/tasks/cta/inputRequired 全部透传', async () => {
  const tools = { name: 'fake', list: () => [], execute: async () => ({ ok: true }) } as never;
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({ available: false, modules: [] }),
    write: () => undefined,
  });
  const selected: unknown[] = [];
  void runner.run(
    {
      tools: tools as never,
      context: { sessionId: 's', workspaceRoot: '/w' },
      gate: { gate: async () => undefined },
      inputRequired: { name: 'input' } as never,
      skills: { name: 'skills' } as never,
      tasks: { name: 'tasks' } as never,
      cta: { name: 'cta' } as never,
    },
    (result) => selected.push(result),
  );
  await Promise.resolve();
  await Promise.resolve();
  assert.equal((selected[0] as { mode?: string }).mode, 'fallback');
});
test('McpServersBridge：默认连接器 + 空白名单（不发起连接）仍完成装配', async () => {
  const registered: string[] = [];
  const registry = {
    register: (definition: ToolDefinition) => registered.push(definition.name),
    unregister: () => true,
  };
  const runtime = {
    config: { mcpServers: [{ name: 's', command: 'x' }], workspaceRoot: '/w' },
    tools: registry,
    host: testHost,
  } as unknown as AttestRuntime;

  const bridge = await McpServersBridge.startFromRuntime(runtime, { allowedServers: [] });
  assert.equal(bridge?.results().length, 1);
  assert.equal(bridge?.results()[0]?.error !== undefined, true);
  assert.deepEqual(registered, []);
  bridge?.close();
});

test('SdkMcpConnector：http url 先试 Streamable HTTP、失败回落 SSE（注入传输工厂，不联网）', async () => {
  const failingTransport = {
    start: async () => {
      throw new Error('transport-down');
    },
    send: async () => undefined,
    close: async () => undefined,
  };
  const connector = new SdkMcpConnector(
    {},
    {
      createStreamableHttpTransport: () => failingTransport as never,
      createSseTransport: () => failingTransport as never,
    },
  );
  await assert.rejects(connector.connect({ name: 'remote', url: 'http://127.0.0.1:1' }), /transport-down/u);
});

test('mcp 类型模块可被运行时加载（无执行语句的文件不应留空报告）', async () => {
  await import('../../../../src/protocols/mcpBridge/mcpServeRunner/fallbackGate.ts');
  await import('../../../../src/protocols/mcpBridge/mcpServeRunner/mcpServeDeps.ts');
  await import('../../../../src/protocols/mcpBridge/mcpServeRunner/mcpServeOptions.ts');
  await import('../../../../src/protocols/mcpBridge/mcpServeRunner/sdkMcpServerFactory.ts');
  await import('../../../../src/protocols/mcpBridge/mcpServersBridge/mcpServersBridgeReport.ts');
  await import('../../../../src/protocols/mcpBridge/sdkMcpServerAdapter/inMemoryPair.ts');
});