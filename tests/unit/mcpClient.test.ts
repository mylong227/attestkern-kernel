/**
 * MCP 客户端判据（`McpClient`，2026-11-08）。
 *
 * 覆盖两条此前**零判据**的面：
 *  1. 握手：`initialize` 必须带上 `clientInfo`，且只声明**真的注入了处理器**的反向能力；
 *  2. 服务端反向请求：`sampling/createMessage` / `roots/list` 由注入处理器应答；
 *     未注入 ⇒ `-32601`（不让对端等到超时）；处理器抛错 ⇒ `-32603`（带可读原因）；
 *     关闭后不再发响应。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpClient } from '../../src/protocols/mcp/mcpClient.ts';
import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import type { RpcMessage } from '../../src/contracts/ports/server/rpcMessage.ts';
import type { Transport } from '../../src/contracts/ports/server/transport.ts';

/** 假传输：记录出站消息，支持注入入站消息与自动应答。 */
class FakeTransport implements Transport {
  public readonly sent: RpcMessage[] = [];
  private listener: ((message: RpcMessage) => void) | undefined;

  public send(message: RpcMessage): void {
    this.sent.push(message);
    // 自动应答 initialize（协议层请求-响应），其余由用例显式 emit。
    if ('method' in message && message.method === McpProtocol.METHOD_INITIALIZE && 'id' in message) {
      this.emit({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 'x' } });
    }
  }

  public onMessage(callback: (message: RpcMessage) => void): void {
    this.listener = callback;
  }

  public emit(message: RpcMessage): void {
    this.listener?.(message);
  }

  public lastOf(id: number | string): RpcMessage | undefined {
    return [...this.sent].reverse().find((message) => 'id' in message && message.id === id);
  }
}

test('握手：带 clientInfo，且只声明已注入的反向能力', async () => {
  const transport = new FakeTransport();
  const client = new McpClient({ transport });
  await client.initialize();
  const request = transport.sent[0];
  assert.ok(request !== undefined && 'method' in request);
  const params = (request as { params?: Record<string, unknown> }).params ?? {};
  assert.equal(params['protocolVersion'], McpProtocol.PROTOCOL_VERSION);
  assert.deepEqual(params['capabilities'], {}, '无处理器 ⇒ 不声明任何反向能力');
  assert.deepEqual(params['clientInfo'], { name: 'omniharness-kernel', version: '0.1.0' });
});

test('握手：注入 sampling / roots ⇒ 如实声明两项能力', async () => {
  const transport = new FakeTransport();
  const client = new McpClient({
    transport,
    serverRequests: {
      sampling: async () => ({ role: 'assistant', content: [] }),
      roots: async () => ({ roots: [] }),
    },
  });
  await client.initialize();
  const params = (transport.sent[0] as { params?: Record<string, unknown> }).params ?? {};
  assert.deepEqual(params['capabilities'], { sampling: {}, roots: { listChanged: false } });
});

test('反向请求：sampling / roots 由注入处理器应答（同 id 回 result）', async () => {
  const transport = new FakeTransport();
  const calls: { method: string; params: unknown }[] = [];
  new McpClient({
    transport,
    serverRequests: {
      sampling: async (params) => {
        calls.push({ method: 'sampling', params });
        return { role: 'assistant', content: [{ type: 'text', text: 'hi' }] };
      },
      roots: async () => ({ roots: [{ uri: 'file:///w', name: 'w' }] }),
    },
  });
  transport.emit({
    jsonrpc: '2.0',
    id: 'srv-1',
    method: McpProtocol.METHOD_SAMPLING_CREATE_MESSAGE,
    params: { messages: [] },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, [{ method: 'sampling', params: { messages: [] } }]);
  const samplingResponse = transport.lastOf('srv-1');
  assert.deepEqual(samplingResponse, {
    jsonrpc: '2.0',
    id: 'srv-1',
    result: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
  });

  transport.emit({ jsonrpc: '2.0', id: 'srv-2', method: McpProtocol.METHOD_ROOTS_LIST });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(transport.lastOf('srv-2'), {
    jsonrpc: '2.0',
    id: 'srv-2',
    result: { roots: [{ uri: 'file:///w', name: 'w' }] },
  });
});

test('未注入处理器 ⇒ 显式回 -32601（绝不让对端等到超时）', async () => {
  const transport = new FakeTransport();
  new McpClient({ transport });
  transport.emit({ jsonrpc: '2.0', id: 7, method: McpProtocol.METHOD_SAMPLING_CREATE_MESSAGE });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const response = transport.lastOf(7) as { error?: { code?: number } } | undefined;
  assert.equal(response?.error?.code, McpProtocol.ERROR_METHOD_NOT_FOUND);
});

test('处理器抛错 ⇒ -32603 且原因可读', async () => {
  const transport = new FakeTransport();
  new McpClient({
    transport,
    serverRequests: {
      sampling: async () => {
        throw new Error('sampler down');
      },
    },
  });
  transport.emit({ jsonrpc: '2.0', id: 8, method: McpProtocol.METHOD_SAMPLING_CREATE_MESSAGE });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const response = transport.lastOf(8) as { error?: { code?: number; message?: string } } | undefined;
  assert.equal(response?.error?.code, McpProtocol.ERROR_INTERNAL);
  assert.match(response?.error?.message ?? '', /sampler down/u);
});

test('兜底处理器：未知方法交给 fallback；无 fallback 仍回 -32601', async () => {
  const withFallback = new FakeTransport();
  const seen: string[] = [];
  new McpClient({
    transport: withFallback,
    serverRequests: {
      fallback: async (method) => {
        seen.push(method);
        return { ok: true };
      },
    },
  });
  withFallback.emit({ jsonrpc: '2.0', id: 9, method: 'custom/ping' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(seen, ['custom/ping']);
  assert.deepEqual(withFallback.lastOf(9), { jsonrpc: '2.0', id: 9, result: { ok: true } });

  const without = new FakeTransport();
  new McpClient({ transport: without });
  without.emit({ jsonrpc: '2.0', id: 10, method: 'custom/ping' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal((without.lastOf(10) as { error?: { code?: number } })?.error?.code, McpProtocol.ERROR_METHOD_NOT_FOUND);
});

test('关闭后不再发响应（不向已断开的传输写）', async () => {
  const transport = new FakeTransport();
  const client = new McpClient({ transport, serverRequests: { roots: async () => ({ roots: [] }) } });
  client.close('bye');
  const before = transport.sent.length;
  transport.emit({ jsonrpc: '2.0', id: 11, method: McpProtocol.METHOD_ROOTS_LIST });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(transport.sent.length, before);
});

test('工具列表变化通知触发回调', () => {
  const transport = new FakeTransport();
  const client = new McpClient({ transport });
  let changed = 0;
  client.onToolsChanged(() => {
    changed += 1;
  });
  transport.emit({ jsonrpc: '2.0', method: McpProtocol.NOTIFICATION_TOOLS_LIST_CHANGED });
  assert.equal(changed, 1);
});
