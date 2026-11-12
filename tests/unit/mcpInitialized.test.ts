/**
 * MCP 旧式握手 `notifications/initialized`（M50）：initialize 响应后、任何其它请求前必须发送
 * ——严格服务器（含官方 SDK server）会把 tools/list 等后续请求挡到 10s 超时。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpClient } from '../../src/protocols/mcp/mcpClient.ts';
import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import type { RpcMessage, RpcResponse, Transport } from '../../src/kernel/protocolsSupport.ts';

/** 应答式传输替身：send 的请求由 onRespond 合成响应回灌。 */
const replyTransport = (
  onRespond: (request: RpcMessage, reply: (response: RpcMessage) => void) => void,
): { readonly transport: Transport; readonly sent: RpcMessage[] } => {
  const sent: RpcMessage[] = [];
  let inbound: ((message: RpcMessage) => void) | undefined;
  const transport: Transport = {
    send: (message: RpcMessage): void => {
      sent.push(message);
      onRespond(message, (response: RpcMessage) => inbound?.(response));
    },
    onMessage: (callback: (message: RpcMessage) => void): void => {
      inbound = callback;
    },
  };
  return { transport, sent };
};

test('McpClient.initialize：握手成功后发送 notifications/initialized', async () => {
  const { transport, sent } = replyTransport((request, reply) => {
    const id = (request as { readonly id?: number }).id;
    if (typeof id === 'number') {
      reply({
        jsonrpc: '2.0',
        id,
        result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'srv', version: '1' } },
      } as RpcResponse);
    }
  });
  const client = new McpClient({ transport });
  await client.initialize();
  const notifyIndex = sent.findIndex((message) => 'method' in message && !('id' in message));
  assert.ok(notifyIndex >= 0, 'initialized notification must be sent');
  const notification = sent[notifyIndex] as { readonly method: string };
  assert.equal(notification.method, McpProtocol.NOTIFICATION_INITIALIZED);
  // 顺序约束：initialize 请求（有 id）在通知之前。
  const initIndex = sent.findIndex((message) => 'id' in message);
  assert.ok(initIndex >= 0 && notifyIndex > initIndex, 'notification must follow initialize request');
});

test('McpClient：JSON-RPC 错误响应带机读标记（网关分类锚点）', async () => {
  const { transport } = replyTransport((request, reply) => {
    const id = (request as { readonly id?: number }).id;
    if (typeof id === 'number') {
      if ((request as { readonly method?: string }).method === McpProtocol.METHOD_INITIALIZE) {
        reply({
          jsonrpc: '2.0',
          id,
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'srv', version: '1' } },
        } as RpcResponse);
        return;
      }
      reply({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown tool' } } as RpcResponse);
    }
  });
  const client = new McpClient({ transport });
  await client.initialize();
  await assert.rejects(
    () => client.callTool('broken', {}),
    (error: NodeJS.ErrnoException & { code?: string }) => error.code === McpProtocol.CODE_JSONRPC_ERROR,
  );
});
