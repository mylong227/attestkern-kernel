/**
 * 覆盖率补测（wave2 / protocols-derive）：`McpHttpServer` HTTP 路由 / 鉴权 / SSE。
 *
 * 全部监听 `127.0.0.1:0`（内核分配端口），客户端用 `fetch` 打本机地址；不出网。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { McpHttpServerOptions } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { McpCtaPort } from '../../../../src/contracts/ports/mcp/mcpCtaPort.ts';
import type { McpHttpServerConfig } from '../../../../src/protocols/mcp/mcpHttpSupport/mcpHttpServerConfig.ts';
import { McpHttpServer } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

const tools: ToolPort = {
  name: 'http-tools',
  list: () => [{ name: 'echo', description: '回显', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => ({ callId: call.id, ok: true, output: 'echo-ok' }),
};

const context = { sessionId: 'mcp-http-cov', workspaceRoot: '.' };

const optionsOf = (extra: Partial<McpHttpServerOptions> = {}): McpHttpServerOptions => ({
  tools,
  context,
  serverInfo: { name: 'cov-http', version: '1.0.0' },
  ...extra,
});

/** 现代（2026-07-28）请求体。 */
const modern = (id: number, method: string, params: Record<string, unknown> = {}): Record<string, unknown> => ({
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

/** 现代请求头。 */
const modernHeaders = (method: string, extra: Record<string, string> = {}): Record<string, string> => ({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
  'mcp-method': method,
  ...extra,
});

class Harness {
  public readonly server: McpHttpServer;
  public base = '';
  public port = 0;

  public constructor(config: McpHttpServerConfig = { host: '127.0.0.1', port: 0 }) {
    this.server = new McpHttpServer(optionsOf(), config, testHost);
  }

  public async start(): Promise<this> {
    const address = await this.server.listen();
    this.port = address.port;
    this.base = `http://127.0.0.1:${String(address.port)}`;
    return this;
  }

  public async stop(): Promise<void> {
    await this.server.close();
  }
}

const readUntil = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean,
  timeoutMs = 3_000,
): Promise<string> => {
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + timeoutMs;
  while (!predicate(text)) {
    if (Date.now() > deadline) throw new Error(`SSE 读取超时，已收到：${text.slice(0, 400)}`);
    const next = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), 2_000),
      ),
    ]);
    if (next.done === true) break;
    text += decoder.decode(next.value, { stream: true });
  }
  return text;
};

test('工具进度在同一 POST 返回，保留令牌与请求 ID，无进度时返回 JSON', async () => {
  let report = true;
  const server = new McpHttpServer(optionsOf({ tools: { ...tools, execute: async (call, context) => {
    if (report) {
      for (const n of [-1, NaN, 0, 0, 2, 1, 6]) context.reportProgress?.(n, 5);
      context.reportProgress?.(3, Infinity);
      context.reportProgress?.(4);
    }
    return { callId: call.id, ok: true, output: 'finished' };
  } } }), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  const post = (token: unknown, accept = 'application/json, text/event-stream') => {
    const body = modern(47, 'tools/call', { name: 'echo' });
    const params = body['params'] as Record<string, unknown>;
    Object.assign(params['_meta'] as object, { progressToken: token });
    return fetch('http://127.0.0.1:' + address.port + '/mcp', {
      method: 'POST', headers: modernHeaders('tools/call', { 'mcp-name': 'echo', accept }),
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
  };
  try {
    for (const token of [0, 'p']) {
      const reply = await post(token);
      assert.equal(reply.status, 200);
      assert.match(reply.headers.get('content-type') ?? '', /text\/event-stream/u);
      const frames = (await reply.text()).split('\n').filter(line => line.startsWith('data:'))
        .map(line => JSON.parse(line.slice(5)));
      assert.deepEqual(frames.slice(0, -1).map(frame => frame.params), [
        { progressToken: token, progress: 0, total: 5 }, { progressToken: token, progress: 2, total: 5 },
        { progressToken: token, progress: 4 },
      ]);
      assert.equal(frames.at(-1).id, 47);
      assert.equal(frames.at(-1).result.content[0].text, 'finished');
    }
    for (const response of [await post({}), await post('p', 'application/json')]) {
      assert.match(response.headers.get('content-type') ?? '', /application\/json/u);
      assert.match(await response.text(), /finished/u);
    }
    report = false;
    const reply = await post(1);
    assert.match(reply.headers.get('content-type') ?? '', /application\/json/u);
    assert.match(await reply.text(), /finished/u);
  } finally { await server.close(); }
});

test('进度流断开时取消工具并丢弃后续写入', async () => {
  const cancelled = Promise.withResolvers<void>();
  const limit = AbortSignal.timeout(5000);
  const server = new McpHttpServer(optionsOf({ tools: { ...tools, execute: async (call, context) => {
    const signal = context.signal;
    assert.ok(signal);
    const stop = AbortSignal.any([signal, limit]);
    context.reportProgress?.(1);
    if (!stop.aborted) await new Promise<void>(resolve => stop.addEventListener('abort', () => resolve(), { once: true }));
    context.reportProgress?.(2);
    if (signal.aborted) cancelled.resolve();
    return { callId: call.id, ok: false, error: 'aborted' };
  } } }), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  try {
    const body = modern(48, 'tools/call', { name: 'echo' });
    const params = body['params'] as Record<string, unknown>;
    Object.assign(params['_meta'] as object, { progressToken: 'cancel' });
    const response = await fetch('http://127.0.0.1:' + address.port + '/mcp', {
      method: 'POST', headers: modernHeaders('tools/call', { 'mcp-name': 'echo' }),
      body: JSON.stringify(body), signal: limit,
    });
    assert.ok(response.body);
    const reader = response.body.getReader();
    const frame = await reader.read();
    assert.match(new TextDecoder().decode(frame.value), /notifications\/progress/u);
    await reader.cancel();
    await Promise.race([cancelled.promise, new Promise<void>((_, reject) =>
      limit.addEventListener('abort', () => reject(limit.reason), { once: true }))]);
  } finally { await server.close(); }
});

describe('McpHttpServer 路由与错误口径', () => {
  test('GET /health、OPTIONS 预检、未知路径 404', async () => {
    const harness = await new Harness().start();
    try {
      const health = await fetch(`${harness.base}/mcp`);
      assert.equal(health.status, 200);
      const body = (await health.json()) as { status: string; transport: string; endpoint: string };
      assert.equal(body.status, 'ok');
      assert.equal(body.transport, 'streamable-http');
      assert.equal(body.endpoint, '/mcp');
      const preflight = await fetch(`${harness.base}/mcp`, {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
      assert.ok((preflight.headers.get('access-control-allow-methods') ?? '').includes('POST'));
      const unknown = await fetch(`${harness.base}/other`);
      assert.equal(unknown.status, 404);
      const wrongMethod = await fetch(`${harness.base}/mcp`, { method: 'PUT' });
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.headers.get('allow'), 'GET, POST, OPTIONS');
      const evilOrigin = await fetch(`${harness.base}/mcp`, { headers: { origin: 'http://evil.example' } });
      assert.equal(evilOrigin.headers.get('access-control-allow-origin'), null);
    } finally {
      await harness.stop();
    }
  });

  test('令牌鉴权：缺凭据 401、Bearer/query 通过、OPTIONS 免鉴权', async () => {
    const harness = await new Harness({ host: '127.0.0.1', port: 0, token: 'secret' }).start();
    try {
      const denied = await fetch(`${harness.base}/mcp`);
      assert.equal(denied.status, 401);
      const bearer = await fetch(`${harness.base}/mcp`, { headers: { authorization: 'Bearer secret' } });
      assert.equal(bearer.status, 200);
      const query = await fetch(`${harness.base}/mcp?token=secret`);
      assert.equal(query.status, 200);
      const preflight = await fetch(`${harness.base}/mcp`, {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:1', authorization: 'Bearer wrong' },
      });
      assert.equal(preflight.status, 204);
    } finally {
      await harness.stop();
    }
  });

  test('POST：Content-Type / Accept / body 上限 / 坏 JSON / 非法信封 / 批量 listen', async () => {
    const harness = await new Harness({ host: '127.0.0.1', port: 0, bodyLimitBytes: 4096 }).start();
    try {
      const wrongType = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain', accept: 'application/json' },
        body: '{}',
      });
      assert.equal(wrongType.status, 415);
      const wrongAccept = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/plain' },
        body: '{}',
      });
      assert.equal(wrongAccept.status, 406);
      const tooLarge = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(8_192) } }),
      });
      assert.equal(tooLarge.status, 413);
      const badJson = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: '{not-json',
      });
      assert.equal(badJson.status, 400);
      assert.equal(((await badJson.json()) as { error: { code: number } }).error.code, -32700);
      const badEnvelope = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0' }),
      });
      assert.equal(badEnvelope.status, 400);
      assert.equal(((await badEnvelope.json()) as { error: { code: number } }).error.code, -32600);
      const batchListen = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: defaultHeaders(),
        body: JSON.stringify([
          {
            jsonrpc: '2.0',
            id: 2,
            method: McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN,
            params: {
              _meta: {
                [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
                [McpProtocol.META_CLIENT_CAPABILITIES]: {},
              },
            },
          },
        ]),
      });
      assert.equal(batchListen.status, 400);
    } finally {
      await harness.stop();
    }
  });

  test('POST：现代工具清单 / 旧请求拒绝 / 通知忽略 / 未知方法错误', async () => {
    const harness = await new Harness().start();
    try {
      const list = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/list'),
        body: JSON.stringify(modern(11, 'tools/list')),
      });
      assert.equal(list.status, 200);
      const listBody = (await list.json()) as { id: number; result: { tools: { name: string }[] } };
      assert.equal(listBody.id, 11);
      assert.deepEqual(listBody.result.tools.map((tool) => tool.name), ['echo']);
      const notification = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
      assert.equal(notification.status, 202);
      const batch = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify([
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          { jsonrpc: '2.0', id: 12, method: 'tools/list', params: {} },
        ]),
      });
      assert.equal(batch.status, 200);
      const batchBody = (await batch.json()) as { id: number; error: { code: number } }[];
      assert.deepEqual(batchBody.map((message) => message.id), [12]);
      assert.equal(batchBody[0]?.error.code, -32602, '旧请求不会执行工具');
      const unknown = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('no/such'),
        body: JSON.stringify(modern(13, 'no/such')),
      });
      assert.equal(unknown.status, 404);
      assert.equal(((await unknown.json()) as { error: { code: number } }).error.code, -32601);
    } finally {
      await harness.stop();
    }
  });

  test('POST：头一致性（版本 / Mcp-Method / Mcp-Name）', async () => {
    const harness = await new Harness().start();
    try {
      const unsupported = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'mcp-protocol-version': '1999-01-01',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tools/list', params: {} }),
      });
      assert.equal(unsupported.status, 400);
      assert.equal(((await unsupported.json()) as { error: { code: number } }).error.code, -32022);
      const missingVersion = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'mcp-method': 'tools/list' },
        body: JSON.stringify(modern(22, 'tools/list')),
      });
      assert.equal(missingVersion.status, 400);
      assert.equal(((await missingVersion.json()) as { error: { code: number } }).error.code, -32020);
      const versionMismatch = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { ...modernHeaders('tools/list'), 'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION },
        body: JSON.stringify(modern(23, 'tools/list')),
      });
      assert.equal(versionMismatch.status, 400);
      const methodMismatch = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/call'),
        body: JSON.stringify(modern(24, 'tools/list')),
      });
      assert.equal(methodMismatch.status, 400);
      const missingMethod = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
        },
        body: JSON.stringify(modern(25, 'tools/list')),
      });
      assert.equal(missingMethod.status, 400);
      const nameOnOther = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/list', { 'mcp-name': 'echo' }),
        body: JSON.stringify(modern(26, 'tools/list')),
      });
      assert.equal(nameOnOther.status, 400);
      const nameMismatch = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/call', { 'mcp-name': 'other' }),
        body: JSON.stringify(modern(27, 'tools/call', { name: 'echo', arguments: {} })),
      });
      assert.equal(nameMismatch.status, 400);
      const missingName = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/call'),
        body: JSON.stringify(modern(28, 'tools/call', { name: 'echo', arguments: {} })),
      });
      assert.equal(missingName.status, 400);
      const ok = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/call', { 'mcp-name': 'echo' }),
        body: JSON.stringify(modern(29, 'tools/call', { name: 'echo', arguments: { text: 'hi' } })),
      });
      assert.equal(ok.status, 200);
      const okBody = (await ok.json()) as { id: number; result: { content: { text: string }[]; resultType: string } };
      assert.equal(okBody.id, 29);
      assert.equal(okBody.result.content[0]?.text, 'echo-ok');
      assert.equal(okBody.result.resultType, 'complete');
    } finally {
      await harness.stop();
    }
  });

  test('POST：mcp-ctx-isolation 头（JSON / base64url / 非法）', async () => {
    const seen: unknown[] = [];
    const cta: McpCtaPort = {
      verify: (input) => {
        seen.push(input.attestation);
        return { ok: true };
      },
    };
    const server = new McpHttpServer(optionsOf({ cta }), { host: '127.0.0.1', port: 0 }, testHost);
    const address = await server.listen();
    const base = `http://127.0.0.1:${String(address.port)}`;
    const request = async (header: string): Promise<Response> =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/call', { 'mcp-name': 'echo', 'mcp-ctx-isolation': header }),
        body: JSON.stringify(modern(31, 'tools/call', { name: 'echo', arguments: {} })),
      });
    try {
      const direct = await request(JSON.stringify({ taintLatticeLevel: 'TRUSTED_ONLY' }));
      assert.equal(direct.status, 200);
      const encoded = await request(
        Buffer.from(JSON.stringify({ taintLatticeLevel: 'TRUSTED_ONLY' }), 'utf8').toString('base64url'),
      );
      assert.equal(encoded.status, 200);
      const invalid = await request('{not-json');
      assert.equal(invalid.status, 400);
      assert.ok(seen.length >= 2);
      assert.deepEqual(seen[0], { taintLatticeLevel: 'TRUSTED_ONLY' });
      const modernCall = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/list'),
        body: JSON.stringify(modern(32, 'tools/list')),
      });
      assert.equal(modernCall.status, 200);
    } finally {
      await server.close();
    }
  });

  test('authorize：拒绝 403；抛错 500；放行 200', async () => {
    let decision: 'allow' | 'deny' | 'throw' = 'deny';
    const server = new McpHttpServer(optionsOf(), {
      host: '127.0.0.1',
      port: 0,
      authorize: async () => {
        if (decision === 'throw') throw new Error('鉴权器坏了');
        return decision === 'allow';
      },
    }, testHost);
    const address = await server.listen();
    const base = `http://127.0.0.1:${String(address.port)}`;
    const call = async (): Promise<Response> =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/list'),
        body: JSON.stringify(modern(41, 'tools/list')),
      });
    try {
      assert.equal((await call()).status, 403);
      decision = 'allow';
      assert.equal((await call()).status, 200);
      decision = 'throw';
      assert.equal((await call()).status, 500);
    } finally {
      await server.close();
    }
  });
});

/** 批量/默认请求头。 */
const defaultHeaders = (): Record<string, string> => ({
  'content-type': 'application/json',
  accept: 'application/json',
});

describe('McpHttpServer 补充：CORS 通配与 CTA 头合并', () => {
  test("corsOrigin '*'：任意 Origin 都回显通配", async () => {
    const harness = await new Harness({ host: '127.0.0.1', port: 0, corsOrigin: '*' }).start();
    try {
      const response = await fetch(`${harness.base}/mcp`, {
        headers: { origin: 'http://evil.example' },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('access-control-allow-origin'), '*');
      const preflight = await fetch(`${harness.base}/mcp`, {
        method: 'OPTIONS',
        headers: { origin: 'http://evil.example' },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    } finally {
      await harness.stop();
    }
  });

  test('mcp-ctx-isolation：body 已有 _meta.ctxIsolation 时头不覆盖', async () => {
    const seen: unknown[] = [];
    const server = new McpHttpServer(optionsOf({
      cta: {
        verify: (input) => {
          seen.push(input.attestation);
          return { ok: true };
        },
      },
    }), { host: '127.0.0.1', port: 0 }, testHost);
    const address = await server.listen();
    const base = `http://127.0.0.1:${String(address.port)}`;
    try {
      const body = {
        jsonrpc: '2.0',
        id: 71,
        method: 'tools/call',
        params: {
          name: 'echo',
          arguments: {},
          _meta: {
            [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
            [McpProtocol.META_CLIENT_CAPABILITIES]: {},
            [McpProtocol.META_CTX_ISOLATION]: { taintLatticeLevel: 'MIXED_TAINT' },
          },
        },
      };
      const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/call', {
          'mcp-name': 'echo',
          'mcp-ctx-isolation': JSON.stringify({ taintLatticeLevel: 'TRUSTED_ONLY' }),
        }),
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(seen.at(-1), { taintLatticeLevel: 'MIXED_TAINT' });
    } finally {
      await server.close();
    }
  });

  test('close：结束活跃 SSE 流（不悬挂）', async () => {
    const harness = await new Harness().start();
    const response = await fetch(`${harness.base}/mcp`, {
      method: 'POST',
      headers: { ...modernHeaders(McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN), accept: 'text/event-stream' },
      body: JSON.stringify(modern(81, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, {
        notifications: { toolsListChanged: true },
      })),
    });
    assert.equal(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await readUntil(reader, (text) => text.includes('acknowledged'));
    const closed = await Promise.race([
      harness.server.close().then(() => 'closed'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 2_000)),
    ]);
    assert.equal(closed, 'closed');
    await reader.cancel().catch(() => undefined);
  });
});

describe('McpHttpServer 监听与 SSE', () => {
  test('listen：重复调用回报同一地址；close 幂等；未监听时 close 直接完成', async () => {
    const server = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
    await server.close();
    const first = await server.listen();
    const second = await server.listen();
    assert.equal(second.port, first.port);
    await server.close();
    await server.close();
  });

  test('listen：非回环无 authorize 拒绝启动；端口占用给出可行动错误', async () => {
    const strict = new McpHttpServer(optionsOf(), { host: '0.0.0.0', port: 0 }, testHost);
    await assert.rejects(() => strict.listen(), /非回环 MCP 服务需要配置 authorize/u);
    await strict.close();
    const first = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: 0 }, testHost);
    const address = await first.listen();
    const conflicting = new McpHttpServer(optionsOf(), { host: '127.0.0.1', port: address.port }, testHost);
    try {
      await assert.rejects(() => conflicting.listen(), /监听失败/u);
    } finally {
      await first.close();
      await conflicting.close();
    }
  });

  test('subscriptions/listen：要求现代 _meta 与 SSE Accept；重复 id 409', async () => {
    const harness = await new Harness().start();
    try {
      const legacy = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 51, method: McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, params: {} }),
      });
      assert.equal(legacy.status, 400);
      const noSseAccept = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { ...modernHeaders(McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN), accept: 'application/json' },
        body: JSON.stringify(modern(52, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN)),
      });
      assert.equal(noSseAccept.status, 406);
      const modernListen = (id: number): Promise<Response> =>
        fetch(`${harness.base}/mcp`, {
          method: 'POST',
          headers: { ...modernHeaders(McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN), accept: 'text/event-stream' },
          body: JSON.stringify(modern(id, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, {
            notifications: { toolsListChanged: true },
          })),
        });
      const streamed = await modernListen(53);
      assert.equal(streamed.status, 200);
      assert.match(streamed.headers.get('content-type') ?? '', /text\/event-stream/u);
      const reader = (streamed.body as ReadableStream<Uint8Array>).getReader();
      const ack = await readUntil(reader, (text) => text.includes('acknowledged'));
      assert.match(ack, /notifications\/subscriptions\/acknowledged/u);
      harness.server.mcp.notifyToolsChanged();
      const notified = await readUntil(reader, (text) => text.includes('notifications\/tools\/list_changed'));
      assert.match(notified, /notifications\/tools\/list_changed/u);
      const duplicate = await modernListen(53);
      assert.equal(duplicate.status, 409);
      harness.server.mcp.close();
      await readUntil(reader, () => true, 2_000).catch(() => undefined);
      await reader.cancel().catch(() => undefined);
    } finally {
      await harness.stop();
    }
  });

  test('SSE：客户端断开触发取消投递且不悬挂；close 会结束活跃流', async () => {
    const harness = await new Harness().start();
    const frame = modern(61, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, {
      notifications: { toolsListChanged: true },
    });
    const response = await fetch(`${harness.base}/mcp`, {
      method: 'POST',
      headers: { ...modernHeaders(McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN), accept: 'text/event-stream' },
      body: JSON.stringify(frame),
    });
    assert.equal(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await readUntil(reader, (text) => text.includes('acknowledged'));
    await reader.cancel();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const closed = await Promise.race([
      harness.server.close().then(() => 'closed'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 2_000)),
    ]);
    assert.equal(closed, 'closed');
  });
});
