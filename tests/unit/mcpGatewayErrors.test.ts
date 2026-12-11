/**
 * MCP 网关错误分类（M50 协议边界加固）：JSON-RPC 应用层错误 / 单次超时不是连接死亡，
 * 不得杀子进程并强制重连——远端把工具失败报成 JSON-RPC 错误时，旧实现每次调用都被杀一次。
 *
 * 走真实桥接路径：connectAll → registry.register 注册的工具闭包 → invoke。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpGateway } from '../../src/protocols/mcp/mcpGateway.ts';
import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import type { McpClientPort } from '../../src/contracts/ports/mcp/mcpClientPort.ts';
import type { McpConnectionHandle, McpConnectorPort } from '../../src/contracts/ports/mcp/mcpConnectorPort.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolRegistryPort } from '../../src/contracts/ports/tool/toolRegistryPort.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

const context: ToolContext = { sessionId: 'sess-gateway' } as ToolContext;

interface RegisteredTool {
  readonly name: string;
  readonly handler: (call: ToolCall, context: ToolContext) => Promise<ToolResult>;
}

const registryWith = (captured: RegisteredTool[]): ToolRegistryPort =>
  ({
    register: (definition: { readonly name: string }, handler: (call: ToolCall, context: ToolContext) => Promise<ToolResult>) => {
      captured.push({ name: definition.name, handler });
    },
    unregister: () => undefined,
    list: () => [],
    match: () => undefined,
  }) as unknown as ToolRegistryPort;

test('McpGateway：JSON-RPC 应用层错误保留连接（不触发重连）', async () => {
  let connects = 0;
  let calls = 0;
  const client: McpClientPort = {
    name: 'fake',
    initialize: async () => ({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'srv', version: '1' } }),
    listTools: async () => [{ name: 'toolx', description: '', inputSchema: { type: 'object', properties: {} } }],
    callTool: async () => {
      calls += 1;
      // 远端把「未知工具」报成 JSON-RPC error（连接健康）。
      throw Object.assign(new Error('MCP 错误 -32602: unknown tool'), {
        code: McpProtocol.CODE_JSONRPC_ERROR,
      });
    },
    close: () => undefined,
  } as unknown as McpClientPort;
  const connector: McpConnectorPort = {
    connect: async () => {
      connects += 1;
      const handle: McpConnectionHandle = {
        client,
        close: () => undefined,
        info: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          serverInfo: { name: 'srv', version: '1' },
        },
      };
      return handle;
    },
  } as unknown as McpConnectorPort;
  const captured: RegisteredTool[] = [];
  const gateway = new McpGateway({
    registry: registryWith(captured),
    context,
    servers: [{ name: 'srv-a', command: 'cmd', args: [] }],
    connector,
  });
  await gateway.connectAll();
  const handler = captured[0]?.handler;
  assert.ok(handler !== undefined);
  const first: ToolResult = await handler({ id: 'call-1', name: 'srv-a__toolx', arguments: {} }, context);
  assert.equal(first.ok, false);
  const second: ToolResult = await handler({ id: 'call-2', name: 'srv-a__toolx', arguments: {} }, context);
  assert.equal(second.ok, false);
  // 连接只建立一次（应用层错误后不杀进程不重连）；两次调用都真实到达远端。
  assert.equal(connects, 1);
  assert.equal(calls, 2);
});

test('McpGateway：单次超时保留连接', async () => {
  let connects = 0;
  const client: McpClientPort = {
    name: 'fake',
    initialize: async () => ({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'srv', version: '1' } }),
    listTools: async () => [{ name: 'slow-tool', description: '', inputSchema: { type: 'object', properties: {} } }],
    callTool: async () => {
      throw Object.assign(new Error('MCP 请求超时: tools/call'), {
        code: McpProtocol.CODE_TIMEOUT,
      });
    },
    close: () => undefined,
  } as unknown as McpClientPort;
  const connector: McpConnectorPort = {
    connect: async () => {
      connects += 1;
      return { client, close: () => undefined, info: undefined };
    },
  } as unknown as McpConnectorPort;
  const captured: RegisteredTool[] = [];
  const gateway = new McpGateway({
    registry: registryWith(captured),
    context,
    servers: [{ name: 'srv-b', command: 'cmd', args: [] }],
    connector,
  });
  await gateway.connectAll();
  const handler = captured[0]?.handler;
  assert.ok(handler !== undefined);
  await handler({ id: 'call-1', name: 'srv-b__slow-tool', arguments: {} }, context);
  await handler({ id: 'call-2', name: 'srv-b__slow-tool', arguments: {} }, context);
  assert.equal(connects, 1);
});

test('McpGateway：传输失败（无标记）仍标记失效并重连', async () => {
  let connects = 0;
  const connector: McpConnectorPort = {
    connect: async () => {
      connects += 1;
      const current = connects;
      const client: McpClientPort = {
        name: 'fake',
        initialize: async () => ({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'srv', version: '1' } }),
        listTools: async () => [{ name: 'toolz', description: '', inputSchema: { type: 'object', properties: {} } }],
        callTool: async () => {
          // 第一次连接上的客户端传输死亡（无机读标记的 send 失败）。
          if (current === 1) {
            throw new Error('send failed: EPIPE');
          }
          return { content: [{ type: 'text', text: 'ok' }] };
        },
        close: () => undefined,
      } as unknown as McpClientPort;
      return { client, close: () => undefined, info: undefined };
    },
  } as unknown as McpConnectorPort;
  const captured: RegisteredTool[] = [];
  const gateway = new McpGateway({
    registry: registryWith(captured),
    context,
    servers: [{ name: 'srv-c', command: 'cmd', args: [] }],
    connector,
  });
  await gateway.connectAll();
  const handler = captured[0]?.handler;
  assert.ok(handler !== undefined);
  const failed: ToolResult = await handler({ id: 'call-1', name: 'srv-c__toolz', arguments: {} }, context);
  assert.equal(failed.ok, false);
  const recovered: ToolResult = await handler({ id: 'call-2', name: 'srv-c__toolz', arguments: {} }, context);
  assert.equal(recovered.ok, true);
  assert.equal(connects, 2, 'transport failure must trigger reconnect');
});
