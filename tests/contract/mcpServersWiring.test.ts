/**
 * 契约测试：`config.mcpServers` 真正装配（M10）。
 *
 * 旧状态：`FileConfig.mcpServers` 只被校验，内核没有消费者；`auth` 只校验不生效
 * （WIRING §6 缺口）。本文件钉死：
 *  1. `ConfigFactory.build` 把 `mcpServers` 透传到 `ResolvedConfig`；
 *  2. `McpServersBridge.startFromRuntime(runtime)` 逐台连接、把远端工具注册进工具面（`demo__echo`），
 *     `close()` 反注册；
 *  3. 服务器配置（含 `auth`）原样到达连接器——由缺省 SDK 连接器消费成 Authorization 头。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
  type ModelPort,
} from '../../src/index.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { McpServersBridge, type McpServerConfig } from '../../src/mcp.ts';
import type {
  McpConnectionHandle,
  McpConnectorPort,
} from '../../src/mcp.ts';
import type { McpClientPort } from '../../src/mcp.ts';
/** 最小模型（本测试不驱动回合）。 */
const model: ModelPort = {
  name: 'noop',
  async generate() {
    return { text: 'ok' };
  },
};

/** 假远端客户端：只提供网关需要的工具面。 */
const fakeClient = (): McpClientPort => {
  return {
    initialize: async () => ({
      protocolVersion: '2026-07-28',
      capabilities: { tools: {} },
      serverInfo: { name: 'fake-server', version: '0' },
    }),
    listTools: async () => [
      {
        name: 'echo',
        description: '回显',
        inputSchema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
        },
      },
    ],
    callTool: async (_name, args) => ({
      content: [{ type: 'text', text: String(args['message'] ?? '') }],
      isError: false,
    }),
    listResources: async () => [],
    readResource: async () => {
      throw new Error('not used');
    },
    listPrompts: async () => [],
    getPrompt: async () => '',
    ping: async () => true,
    close: () => undefined,
  };
}

/** 记录收到的服务器配置的假连接器。 */
const fakeConnector = (received: McpServerConfig[]): McpConnectorPort => {
  return {
    connect: async (server): Promise<McpConnectionHandle> => {
      received.push(server);
      return {
        client: fakeClient(),
        info: {
          protocolVersion: '2026-07-28',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-server', version: '0' },
        },
        close: () => undefined,
      };
    },
  };
}

test('m10-mcp-servers-wiring：config.mcpServers 透传 + 连接 + 工具注册/反注册', async () => {
  const servers: McpServerConfig[] = [
    {
      name: 'demo',
      url: 'https://127.0.0.1:9/mcp',
      auth: { type: 'bearer', token: 'secret-token' },
    },
  ];
  const config = ConfigFactory.build({
    workspaceRoot: process.cwd(),
    maxSteps: 2,
    model,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    mcpServers: servers,
  });
  assert.deepEqual(config.mcpServers, servers, 'mcpServers 必须透传到 ResolvedConfig');

  const runtime = await Runtime.createRuntime(config);
  const received: McpServerConfig[] = [];
  const bridge = await McpServersBridge.startFromRuntime(runtime, { connector: fakeConnector(received) });
  assert.ok(bridge !== undefined);
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], servers[0], 'auth 配置必须原样到达连接器');
  assert.deepEqual(bridge?.results()[0]?.tools, ['demo__echo']);
  assert.ok(
    runtime.tools.list().some((definition) => definition.name === 'demo__echo'),
    '远端工具必须注册进运行时工具面',
  );

  bridge?.close();
  assert.equal(
    runtime.tools.list().some((definition) => definition.name === 'demo__echo'),
    false,
    'close() 必须反注册远端工具',
  );
});

test('m10-mcp-servers-empty：未配置服务器时零构造、零连接', async () => {
  const config = ConfigFactory.build({
    workspaceRoot: process.cwd(),
    maxSteps: 2,
    model,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
  });
  const runtime = await Runtime.createRuntime(config);
  let connects = 0;
  const bridge = await McpServersBridge.startFromRuntime(runtime, {
    connector: {
      connect: async () => {
        connects += 1;
        throw new Error('should not connect');
      },
    },
  });
  assert.equal(bridge, undefined);
  assert.equal(connects, 0);
});
