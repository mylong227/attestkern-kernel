/**
 * `SdkMcpConnector` 覆盖率补测（wave2 / browser-mcp）。
 *
 * 传输层全部经 `SdkMcpConnectorDeps` 注入（缺省分支只构造官方传输对象、不连接、不 spawn），
 * `SdkMcpClientAdapter.connect` 被进程内假实现替换，避免真实子进程 / 网络。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type { Transport } from '@modelcontextprotocol/client';
import type { SdkMcpClientAdapter } from '../../../../src/protocols/mcpBridge/sdkMcpClientAdapter.ts';
import { SdkMcpClientAdapter as RealAdapter } from '../../../../src/protocols/mcpBridge/sdkMcpClientAdapter.ts';
import { SdkMcpConnector } from '../../../../src/protocols/mcpBridge/sdkMcpConnector.ts';
import type { McpServerConfig } from '../../../../src/contracts/ports/mcp/mcpServerConfig.ts';
import type { McpInitializeResult } from '../../../../src/contracts/ports/mcp/mcpProtocolTypes.ts';

class FakeTransport {
  public closes = 0;
  public rejectClose = false;

  public async close(): Promise<void> {
    this.closes += 1;
    if (this.rejectClose) throw new Error('transport-close-boom');
  }
}

class FakeClient {
  public initError: unknown;
  public initializeCalls = 0;
  public closeCalls = 0;
  public readonly info: McpInitializeResult = {
    protocolVersion: '2026-07-28',
    capabilities: { tools: {} },
    serverInfo: { name: 'fake', version: '1.0.0' },
  };

  public async initialize(): Promise<McpInitializeResult> {
    this.initializeCalls += 1;
    if (this.initError !== undefined) throw this.initError;
    return this.info;
  }

  public close(): void {
    this.closeCalls += 1;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

const transportOf = (): FakeTransport => new FakeTransport();

const asClient = (client: FakeClient): SdkMcpClientAdapter =>
  client as unknown as SdkMcpClientAdapter;

const connectSpy = () => vi.spyOn(RealAdapter, 'connect');

test('stdio：完整参数透传、握手信息返回、close 同时关闭客户端与传输', async () => {
  const client = new FakeClient();
  const spy = connectSpy().mockResolvedValue(asClient(client));
  const transport = transportOf();
  const seen: unknown[] = [];
  const connector = new SdkMcpConnector(
    {},
    {
      createStdioTransport: (parameters) => {
        seen.push(parameters);
        return transport as unknown as Transport;
      },
    },
  );
  const server: McpServerConfig = {
    name: 'local',
    command: 'node',
    args: ['server.js', '--flag'],
    env: { TOKEN: 'x' },
    cwd: '/tmp/mcp',
  };

  const handle = await connector.connect(server, 1_500);
  assert.equal(handle.info.protocolVersion, '2026-07-28');
  assert.equal(handle.info.serverInfo.name, 'fake');
  assert.deepEqual(seen[0], {
    command: 'node',
    args: ['server.js', '--flag'],
    env: { TOKEN: 'x' },
    cwd: '/tmp/mcp',
  });
  const options = spy.mock.calls[0]?.[1] as {
    readonly clientName: string;
    readonly clientVersion: string;
    readonly timeoutMs: number | undefined;
  };
  assert.equal(options.clientName, 'attestkern');
  assert.equal(options.clientVersion, '0.1.0');
  assert.equal(options.timeoutMs, 1_500);
  assert.equal(client.initializeCalls, 1);
  assert.equal(spy.mock.calls[0]?.[0], transport);

  handle.close();
  assert.equal(client.closeCalls, 1);
  assert.equal(transport.closes, 1);
});

test('stdio：缺省客户端元数据 / 只给 command 时不写空可选字段', async () => {
  const client = new FakeClient();
  const spy = connectSpy().mockResolvedValue(asClient(client));
  const seen: unknown[] = [];
  const connector = new SdkMcpConnector(
    { clientName: 'custom', clientVersion: '2.0.0' },
    {
      createStdioTransport: (parameters) => {
        seen.push(parameters);
        return transportOf() as unknown as Transport;
      },
    },
  );
  const handle = await connector.connect({ name: 'min', command: 'node' });
  assert.deepEqual(seen[0], { command: 'node' });
  const options = spy.mock.calls[0]?.[1] as {
    readonly clientName: string;
    readonly clientVersion: string;
    readonly timeoutMs: number | undefined;
  };
  assert.equal(options.clientName, 'custom');
  assert.equal(options.clientVersion, '2.0.0');
  assert.equal(options.timeoutMs, undefined);
  handle.close();
});

test('stdio：缺 command 立即拒绝且不创建传输', async () => {
  let created = 0;
  const connector = new SdkMcpConnector(
    {},
    {
      createStdioTransport: () => {
        created += 1;
        return transportOf() as unknown as Transport;
      },
    },
  );
  await assert.rejects(connector.connect({ name: 'broken' }), /缺 command/u);
  assert.equal(created, 0);
});

test('stdio：connect 失败关闭传输并原样抛出（关闭自身失败被吞掉）', async () => {
  const transport = transportOf();
  const failure = new Error('handshake-failed');
  const connector = new SdkMcpConnector(
    {},
    {
      createStdioTransport: () => transport as unknown as Transport,
    },
  );
  const spy = connectSpy().mockRejectedValue(failure);
  await assert.rejects(connector.connect({ name: 'x', command: 'node' }), (error: unknown) => {
    assert.equal(error, failure);
    return true;
  });
  assert.equal(transport.closes, 1);

  const rejectTransport = transportOf();
  rejectTransport.rejectClose = true;
  connectSpy().mockRejectedValue(new Error('again'));
  const rejecting = new SdkMcpConnector(
    {},
    {
      createStdioTransport: () => rejectTransport as unknown as Transport,
    },
  );
  await assert.rejects(rejecting.connect({ name: 'x', command: 'node' }), /again/u);
  assert.equal(rejectTransport.closes, 1);
  assert.equal(spy.mock.calls.length >= 1, true);
});

test('stdio：initialize 失败也关闭传输并抛出', async () => {
  const client = new FakeClient();
  client.initError = new Error('initialize-failed');
  connectSpy().mockResolvedValue(asClient(client));
  const transport = transportOf();
  const connector = new SdkMcpConnector(
    {},
    {
      createStdioTransport: () => transport as unknown as Transport,
    },
  );
  await assert.rejects(connector.connect({ name: 'x', command: 'node' }), /initialize-failed/u);
  assert.equal(transport.closes, 1);
});

test('stdio：缺省 transport 工厂构造 StdioClientTransport（不 spawn）', async () => {
  const client = new FakeClient();
  connectSpy().mockResolvedValue(asClient(client));
  const connector = new SdkMcpConnector();
  const handle = await connector.connect({ name: 'default', command: process.execPath });
  assert.equal(handle.info.protocolVersion, '2026-07-28');
  handle.close();
  assert.equal(client.closeCalls, 1);
});

test('远端：http(s) 优先 StreamableHTTP，携带合并后的请求头', async () => {
  const client = new FakeClient();
  const spy = connectSpy().mockResolvedValue(asClient(client));
  const targets: { readonly url: string; readonly headers: unknown }[] = [];
  const transport = transportOf();
  const connector = new SdkMcpConnector(
    {},
    {
      createStreamableHttpTransport: (target, headers) => {
        targets.push({ url: target.href, headers });
        return transport as unknown as Transport;
      },
    },
  );
  const handle = await connector.connect({
    name: 'remote',
    url: 'http://127.0.0.1:9/mcp',
    headers: { 'X-Static': '1' },
  });
  assert.equal(targets[0]?.url, 'http://127.0.0.1:9/mcp');
  assert.deepEqual(targets[0]?.headers, { 'X-Static': '1' });
  assert.equal(spy.mock.calls[0]?.[0], transport);
  handle.close();
  assert.equal(transport.closes, 1);
});

test('远端：解析请求头期间配置发生变化时仍使用本次选定的地址', async () => {
  connectSpy().mockResolvedValue(asClient(new FakeClient()));
  const targets: string[] = [];
  const connector = new SdkMcpConnector({}, {
    createStreamableHttpTransport: (target) => {
      targets.push(target.href);
      return transportOf() as unknown as Transport;
    },
  });
  const server = { name: 'first', url: 'https://first.invalid/mcp' };
  const pending = connector.connect(server);
  server.url = 'https://second.invalid/mcp';
  const handle = await pending;
  try {
    assert.deepEqual(targets, ['https://first.invalid/mcp']);
  } finally {
    handle.close();
  }
});

test('远端：StreamableHTTP 失败回落 SSE（如实降级）', async () => {
  const client = new FakeClient();
  const httpTransport = transportOf();
  const sseTransport = transportOf();
  const order: string[] = [];
  connectSpy().mockImplementation(async (transport: unknown) => {
    if (transport === (httpTransport as unknown)) throw new Error('http-unsupported');
    order.push('sse');
    return asClient(client);
  });
  const connector = new SdkMcpConnector(
    {},
    {
      createStreamableHttpTransport: () => httpTransport as unknown as Transport,
      createSseTransport: () => sseTransport as unknown as Transport,
    },
  );
  const handle = await connector.connect({ name: 'legacy', url: 'http://127.0.0.1:9/sse' });
  assert.deepEqual(order, ['sse']);
  assert.equal(httpTransport.closes, 1);
  handle.close();
  assert.equal(sseTransport.closes, 1);
});

test('远端：两种传输都失败时抛出，且各自都已关闭', async () => {
  const httpTransport = transportOf();
  const sseTransport = transportOf();
  const failure = new Error('all-transports-down');
  connectSpy().mockRejectedValue(failure);
  const connector = new SdkMcpConnector(
    {},
    {
      createStreamableHttpTransport: () => httpTransport as unknown as Transport,
      createSseTransport: () => sseTransport as unknown as Transport,
    },
  );
  await assert.rejects(connector.connect({ name: 'down', url: 'https://example.test/mcp' }), (error: unknown) => {
    assert.equal(error, failure);
    return true;
  });
  assert.equal(httpTransport.closes, 1);
  assert.equal(sseTransport.closes, 1);
});

test('远端：非 http/https url 拒绝且不创建任何传输', async () => {
  let created = 0;
  const connector = new SdkMcpConnector(
    {},
    {
      createStreamableHttpTransport: () => {
        created += 1;
        return transportOf() as unknown as Transport;
      },
      createSseTransport: () => {
        created += 1;
        return transportOf() as unknown as Transport;
      },
    },
  );
  await assert.rejects(
    connector.connect({ name: 'bad', url: 'ftp://example.test/mcp' }),
    /必须是 http\/https/u,
  );
  assert.equal(created, 0);
});

test('远端：缺省 transport 工厂构造官方 HTTP / SSE 传输（不连接）', async () => {
  const client = new FakeClient();
  connectSpy().mockResolvedValue(asClient(client));
  const connector = new SdkMcpConnector();
  const handle = await connector.connect({ name: 'default-remote', url: 'http://127.0.0.1:9/mcp' });
  assert.equal(handle.info.protocolVersion, '2026-07-28');
  handle.close();
  assert.equal(client.closeCalls, 1);
});

test('远端：缺省工厂在 HTTP 失败后构造官方 SSE 传输', async () => {
  const client = new FakeClient();
  let calls = 0;
  connectSpy().mockImplementation(async () => {
    calls += 1;
    if (calls === 1) throw new Error('streamable-unsupported');
    return asClient(client);
  });
  const connector = new SdkMcpConnector();
  const handle = await connector.connect({ name: 'default-sse', url: 'http://127.0.0.1:9/sse' });
  assert.equal(calls, 2);
  assert.equal(handle.info.protocolVersion, '2026-07-28');
  handle.close();
});

test('远端：url 内嵌凭据拒绝且不创建任何传输', async () => {
  let created = 0;
  const connector = new SdkMcpConnector(
    {},
    {
      createStreamableHttpTransport: () => {
        created += 1;
        return transportOf() as unknown as Transport;
      },
      createSseTransport: () => {
        created += 1;
        return transportOf() as unknown as Transport;
      },
    },
  );
  await assert.rejects(
    connector.connect({ name: 'cred', url: 'https://user:pass@example.test/mcp' }),
    /不得内嵌凭据/u,
  );
  assert.equal(created, 0);
});
