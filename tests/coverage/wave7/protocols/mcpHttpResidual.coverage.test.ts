/**
 * wave7 / cov-x：MCP Streamable HTTP 服务端残余分支。
 *
 * HTTP 只监听 `127.0.0.1:0`；没有真实网络出入口。同步抛错/服务端抛错用**注入方法**触发，
 * 断言的是「已建立响应流之后仍按协议收尾」这类防御路径。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'vitest';

import type { McpHttpServerConfig } from '../../../../src/protocols/mcp/mcpHttpSupport/mcpHttpServerConfig.ts';
import type { McpHttpServerOptions } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import type { RpcMessage } from '../../../../src/contracts/server/jsonRpc.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import { McpClientCapabilitiesGuard } from '../../../../src/protocols/mcp/mcpClientCapabilitiesGuard.ts';
import { McpHttpServer } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

const tools: ToolPort = {
  name: 'cov-x-mcp-tools',
  list: () => [
    { name: 'echo', description: '回显', parameters: { type: 'object', properties: {} } },
    { name: 'huge', description: '超大输出', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (call) => ({
    callId: call.id,
    ok: true,
    output: call.name === 'huge' ? 'x'.repeat(8 * 1024 * 1024 + 16) : 'echo-ok',
  }),
};

const optionsOf = (extra: Partial<McpHttpServerOptions> = {}): McpHttpServerOptions => ({
  tools,
  context: { sessionId: 'cov-x-mcp', workspaceRoot: '.' },
  serverInfo: { name: 'cov-x-http', version: '1.0.0' },
  ...extra,
});

const modernHeaders = (method: string, accept = 'application/json, text/event-stream'): Record<string, string> => ({
  'content-type': 'application/json',
  accept,
  'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
  'mcp-method': method,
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

test('McpHttpServer：无归属的传输帧落 unrouted 告警（不写坏任何连接）', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  await server.listen();
  try {
    const transport = (server as unknown as { transport: { send(message: RpcMessage): void } }).transport;
    transport.send({ jsonrpc: '2.0', method: 'notifications/cov-x' } as RpcMessage);
  } finally {
    await server.close();
  }
});

test('McpHttpServer.listen：底层 listen 同步抛错时转成可行动监听错误', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  const http = (server as unknown as { http: { listen(port: number, host: string): void } }).http;
  const original = http.listen;
  http.listen = () => {
    throw new Error('sync listen boom');
  };
  try {
    await assert.rejects(server.listen(), /MCP Streamable HTTP 监听失败/u);
  } finally {
    http.listen = original;
    await server.close();
  }
});

test('McpHttpServer：订阅流处理抛错时按 SSE 协议写错误帧并收尾', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  server.mcp.handle = async () => {
    throw new Error('listen-boom');
  };
  try {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: modernHeaders(McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, 'text/event-stream'),
      body: modernBody(901, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, {
        notifications: { toolsListChanged: true },
      }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /listen-boom/u);
  } finally {
    await server.close();
  }
});

test('McpHttpServer.close：结束活跃订阅流后正常关闭（不悬挂）', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: modernHeaders(McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, 'text/event-stream'),
    body: modernBody(902, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, {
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

test('McpHttpServer：请求无 Host 头时 URL 基准回落到 localhost', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  try {
    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect(address.port, '127.0.0.1', () => {
        socket.write('GET /mcp HTTP/1.0\r\nConnection: close\r\n\r\n');
      });
      let data = '';
      socket.on('data', (chunk: Buffer) => {
        data += chunk.toString('utf8');
      });
      socket.on('error', reject);
      socket.on('end', () => resolve(data));
      socket.setTimeout(5_000, () => {
        socket.destroy();
        reject(new Error('raw request timeout'));
      });
    });
    assert.match(raw, /HTTP\/1\.1 200/u);
    assert.match(raw, /"status":"ok"/u);
  } finally {
    await server.close();
  }
});

test('McpHttpServer / mcpMethodService：超过 8 MiB 的工具结果被有界截断', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  try {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { ...modernHeaders('tools/call'), 'mcp-name': 'huge' },
      body: modernBody(903, 'tools/call', { name: 'huge', arguments: {} }),
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { result?: { content?: { text?: string }[] } };
    const text = payload.result?.content?.[0]?.text ?? '';
    assert.match(text, /已截断/u);
  } finally {
    await server.close();
  }
});

/** 内存版 SSE 响应（白盒驱动 handleListen 的背压/收尾分支）。 */
class FakeListenResponse {
  public readonly writes: string[] = [];
  public writableEnded = false;
  private closeListener: (() => void) | undefined;

  public writeHead(): void {}

  public flushHeaders(): void {}

  public write(chunk: string): boolean {
    this.writes.push(chunk);
    return false;
  }

  public end(): void {
    this.writableEnded = true;
  }

  public on(_event: string, listener: () => void): void {
    this.closeListener = listener;
  }

  public get writableLength(): number {
    return 9 * 1024 * 1024;
  }

  public emitClose(): void {
    this.closeListener?.();
  }
}

type ListenInternals = {
  handleListen(response: unknown, message: unknown): Promise<void>;
  sse: Map<string, { writableEnded: boolean; end(): void }>;
  transport: { send(message: RpcMessage): void };
};

test('McpHttpServer.handleListen：SSE 慢客户端积压超限即断开该订阅流', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  server.mcp.handle = async () => undefined;
  const internals = server as unknown as ListenInternals;
  const response = new FakeListenResponse();
  await internals.handleListen(response, {
    jsonrpc: '2.0',
    id: 'cov-x-sub',
    method: McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN,
    params: {},
  });
  internals.transport.send({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: { _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: 'cov-x-sub' }, progress: 1 },
  } as RpcMessage);
  assert.equal(response.writableEnded, true, '超限即断开，避免 ServerResponse 缓冲无限增长');
  await server.close();
});

test('McpHttpServer.close：未监听的实例仍结束残留订阅响应（幂等收尾）', async () => {
  const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
  const internals = server as unknown as ListenInternals;
  const response = { writableEnded: false, ended: 0, end(): void { this.ended += 1; } };
  internals.sse.set('cov-x-residual', response as unknown as { writableEnded: boolean; end(): void });
  await server.close();
  assert.equal(response.ended, 1);
  assert.equal(internals.sse.size, 0);
});

test('McpClientCapabilitiesGuard：未知 MRTR 输入方法按参数错误拒绝', () => {
  assert.throws(
    () =>
      McpClientCapabilitiesGuard.assertDeclared(
        { bad: { method: 'unknown/create' } } as unknown as Parameters<
          typeof McpClientCapabilitiesGuard.assertDeclared
        >[0],
        {},
      ),
    /不支持的 MRTR 输入方法/u,
  );
});

test('McpHttpServer：非回环绑定且未配置 authorize 时拒绝启动', async () => {
  const config: McpHttpServerConfig = { host: '0.0.0.0', port: 0 };
  const server = new McpHttpServer(optionsOf(), config, testHost);
  await assert.rejects(server.listen(), /非回环 MCP 服务需要配置 authorize/u);
  await server.close();
});
