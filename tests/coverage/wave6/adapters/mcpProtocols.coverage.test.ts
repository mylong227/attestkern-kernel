/**
 * wave6 / cov-v：MCP 无状态客户端 / 订阅回路 / Streamable HTTP 服务端。
 *
 * HTTP 全部监听 `127.0.0.1:0` 并由本机 fetch 打；不出网。订阅与 MRTR 用内存假传输。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { McpHttpServerConfig } from '../../../../src/protocols/mcp/mcpHttpSupport/mcpHttpServerConfig.ts';
import type { McpHttpServerOptions } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import type { McpInputHandler } from '../../../../src/contracts/ports/mcp/mcpInputHandler.ts';
import type { RpcMessage } from '../../../../src/contracts/server/jsonRpc.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import { McpHttpServer } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpStatelessClient } from '../../../../src/protocols/mcp/mcpStatelessClient.ts';

/** 内存传输：记录出站、允许注入入站。 */
class FakeTransport implements Transport {
  public readonly sent: RpcMessage[] = [];
  private listener: ((message: RpcMessage) => void) | undefined;

  public send(message: RpcMessage): void {
    this.sent.push(message);
  }

  public onMessage(callback: (message: RpcMessage) => void): void {
    this.listener = callback;
  }

  public emit(message: RpcMessage): void {
    this.listener?.(message);
  }

  public respond(id: number, result: unknown): void {
    this.emit({ jsonrpc: '2.0', id, result });
  }

  public lastId(): number {
    for (let index = this.sent.length - 1; index >= 0; index -= 1) {
      const message = this.sent[index];
      if (message !== undefined && 'method' in message && 'id' in message && typeof message.id === 'number') {
        return message.id;
      }
    }
    return 0;
  }
}

const waitFor = async (condition: () => boolean, label: string): Promise<void> => {
  for (let index = 0; index < 200; index += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`等待超时：${label}`);
};

const h = { sessionId: 'cov-v-mcp', workspaceRoot: '.' };

test('McpStatelessClient：initialize 的各回落分支（版本 / capabilities / serverInfo）', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });

  const fallbackVersion = client.initialize();
  transport.respond(transport.lastId(), { supportedVersions: ['2025-11-25'] });
  const fallback = await fallbackVersion;
  assert.equal(fallback.protocolVersion, '2025-11-25');
  assert.deepEqual(fallback.capabilities, { tools: {}, resources: {}, prompts: {} });
  assert.deepEqual(fallback.serverInfo, { name: 'unknown', version: 'unknown' });

  const metaInfo = client.initialize();
  transport.respond(transport.lastId(), {
    _meta: { [McpProtocol.META_SERVER_INFO]: { name: 'meta-srv', version: '9' } },
  });
  const fromMeta = await metaInfo;
  assert.equal(fromMeta.serverInfo.name, 'meta-srv');
  assert.equal(fromMeta.protocolVersion, McpProtocol.PROTOCOL_VERSION_V2);

  const supportedModern = client.initialize();
  transport.respond(transport.lastId(), {
    supportedVersions: [McpProtocol.PROTOCOL_VERSION_V2, '2025-11-25'],
  });
  assert.equal((await supportedModern).protocolVersion, McpProtocol.PROTOCOL_VERSION_V2);
  client.close();
});

test('McpStatelessClient：MRTR 既无 inputRequests 也无 requestState ⇒ 立即 fail-closed', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const pending = client.callTool('deploy', {});
  transport.respond(transport.lastId(), { resultType: 'input_required' });
  await assert.rejects(pending, /没有 inputRequests\/requestState/u);
  client.close();
});

test('McpStatelessClient：MRTR 三轮后仍要求输入 ⇒ 抛错（防死循环）', async () => {
  const transport = new FakeTransport();
  const handler: McpInputHandler = {
    resolve: async (requests) => requests.map((request) => ({ id: request.id, value: 'ok' })),
  };
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000, inputHandler: handler });
  const pending = client.callTool('deploy', {});
  const settled = pending.then(
    () => undefined,
    (error: unknown) => error,
  );
  let lastSeen = 0;
  for (let round = 0; round < 4; round += 1) {
    await waitFor(() => transport.lastId() > lastSeen, `第 ${String(round)} 轮请求`);
    lastSeen = transport.lastId();
    transport.respond(lastSeen, {
      resultType: 'input_required',
      inputRequests: { confirm: { params: { prompt: '继续？' } } },
      requestState: `s-${String(round)}`,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const failure = await settled;
  assert.ok(failure instanceof Error);
  assert.match(failure.message, /MRTR 重试 3 轮后/u);
  client.close();
});

test('McpStatelessClient：task 结果形状不全 ⇒ 不挂 task；完整形状字段逐个保留', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const badTask = client.callTool('slow', {});
  transport.respond(transport.lastId(), { resultType: 'task', status: 'working' });
  await assert.rejects(badTask, /延迟任务快照非法/);

  const get = client.getTask('t1');
  transport.respond(transport.lastId(), {
    taskId: 't1',
    status: 'failed',
    statusMessage: 'boom',
    ttlMs: 30_000,
    pollIntervalMs: 500,
    result: { ok: false },
    error: { code: 1, message: 'e' },
    inputRequests: { q: {} },
  });
  const task = await get;
  assert.equal(task?.statusMessage, 'boom');
  assert.equal(task?.ttlMs, 30_000);
  assert.equal(task?.pollIntervalMs, 500);
  assert.deepEqual(task?.result, { ok: false });
  assert.deepEqual(task?.error, { code: 1, message: 'e' });
  assert.deepEqual(task?.inputRequests, { q: {} });
  client.close();
});

test('McpStatelessClient：callTool structuredContent 透传 / readResource 顶层回落 / ping 失败', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const call = client.callTool('echo', {});
  transport.respond(transport.lastId(), { content: [], structuredContent: { a: 1 } });
  assert.deepEqual((await call).structuredContent, { a: 1 });

  const read = client.readResource('file:///fallback');
  transport.respond(transport.lastId(), { uri: 'file:///top', mimeType: 'text/plain', text: 'top' });
  assert.deepEqual(await read, { uri: 'file:///top', mimeType: 'text/plain', text: 'top' });

  const plain = client.readResource('file:///no-fields');
  transport.respond(transport.lastId(), { contents: [] });
  assert.deepEqual(await plain, { uri: 'file:///no-fields', text: '' });

  const ping = client.ping();
  transport.emit({ jsonrpc: '2.0', id: transport.lastId(), error: { code: -1, message: 'down' } });
  assert.equal(await ping, false);
  client.close();
});

test('McpStatelessClient：关闭后 listen 拒绝；在途订阅随 close 失败', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const pending = client.listen({ toolsListChanged: true });
  client.close();
  await assert.rejects(pending, /连接已关闭/u);
  await assert.rejects(client.listen({}), /客户端已关闭/u);
});

test('McpStatelessClient：订阅 ack 超时 / 服务端完成响应 / 无关通知被忽略', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 25 });
  await assert.rejects(client.listen({ toolsListChanged: true }), /订阅 ack 超时/u);

  const closed: unknown[] = [];
  const acked = client.listen({ toolsListChanged: true }, { onClose: (result) => closed.push(result) });
  const id = transport.lastId();
  transport.emit({
    jsonrpc: '2.0',
    method: McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED,
    params: { notifications: 'not-an-object', _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: id } },
  });
  const subscription = await acked;
  assert.deepEqual(subscription.acknowledged, {});
  transport.emit({ jsonrpc: '2.0', id, result: { done: true } });
  assert.deepEqual(closed, [{ done: true }]);

  transport.emit({ jsonrpc: '2.0', method: 'notifications/tools/list_changed', params: {} });
  transport.emit({
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
    params: { _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: 999 } },
  });
  client.close();
});

const tools: ToolPort = {
  name: 'cov-http-tools',
  list: () => [{ name: 'echo', description: '回显', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => ({ callId: call.id, ok: true, output: 'echo-ok' }),
};

const optionsOf = (extra: Partial<McpHttpServerOptions> = {}): McpHttpServerOptions => ({
  tools,
  context: h,
  serverInfo: { name: 'cov-http', version: '1.0.0' },
  ...extra,
});

const modernHeaders = (method: string, extra: Record<string, string> = {}): Record<string, string> => ({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
  'mcp-method': method,
  ...extra,
});

const modernBody = (id: number, method: string, params: Record<string, unknown> = {}): string =>
  JSON.stringify({
    jsonrpc: '2.0',
    id,
    method,
    params: {
      ...params,
      _meta: {
        [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
        [McpProtocol.META_CLIENT_CAPABILITIES]: {},
      },
    },
  });

test('McpHttpServer：无订阅时发布通知落到 unrouted 告警分支', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  await server.listen();
  try {
    server.mcp.notifyToolsChanged();
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    await server.close();
  }
});

test('McpHttpServer：订阅流在 close 时被结束（shutdown 收尾）', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: modernHeaders(McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, { accept: 'text/event-stream' }),
    body: modernBody(201, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, {
      notifications: { toolsListChanged: true },
    }),
  });
  assert.equal(response.status, 200);
  const closed = await Promise.race([
    server.close().then(() => 'closed'),
    new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 2_000)),
  ]);
  assert.equal(closed, 'closed');
  await response.body?.cancel().catch(() => undefined);
});

test('McpHttpServer：权限守卫抛错在已发送响应头后只 end 不写第二份', async () => {
  const config: McpHttpServerConfig = { host: '127.0.0.1', port: 0 };
  const server = new McpHttpServer(optionsOf(), config, testHost);
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  try {
    // 服务端在 SSE 头发出后由订阅服务同步抛 McpError：错误帧仍按流协议写出。
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: modernHeaders(McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, { accept: 'text/event-stream' }),
      body: modernBody(202, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, {
        notifications: 'not-an-object',
      }),
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /notifications/u);
  } finally {
    await server.close();
  }
});
