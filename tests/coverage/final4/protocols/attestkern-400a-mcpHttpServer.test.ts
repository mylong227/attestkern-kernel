/**
 * 覆盖率收口（attestkern-400a / protocols）：`McpHttpServer` 剩余分支。
 *
 * 覆盖点（对应 `mcpHttpServer.ts` 的缺口行）：
 *  - `options.serverInfo ?? 默认值`（GET 健康自述）；
 *  - `new URL(...)` 抛错的 400 兜底（原始 socket 造非法 Host）；
 *  - `mcp-ctx-isolation` 头：无 params 的通知、`_meta` 非对象、非法 JSON/数组；
 *  - `authorize` 抛非 Error（`String(error)` 兜底）；
 *  - 带 id 的通知（服务端不产响应 ⇒ 202）。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, test } from 'vitest';

import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { McpHttpServerOptions } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import type { McpHttpServerConfig } from '../../../../src/protocols/mcp/mcpHttpSupport/mcpHttpServerConfig.ts';
import { McpHttpServer } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

const tools: ToolPort = {
  name: 'attestkern-400a-http-tools',
  list: () => [{ name: 'echo', description: '回显', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => ({ callId: call.id, ok: true, output: 'echo-ok' }),
};

const optionsOf = (extra: Partial<McpHttpServerOptions> = {}): McpHttpServerOptions => ({
  tools,
  context: { sessionId: 'attestkern-400a-mcp-http', workspaceRoot: '.' },
  ...extra,
});

/** 现代（2026-07-28）请求体。 */
const modern = (
  id: number,
  method: string,
  params: Record<string, unknown> = {},
): Record<string, unknown> => ({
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

const modernHeaders = (method: string, extra: Record<string, string> = {}): Record<string, string> => ({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
  'mcp-method': method,
  ...extra,
});

/** 原始 TCP 请求：用来构造 `new URL(...)` 会拒绝的 Host 头。 */
const rawRequest = (port: number, payload: string): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(payload);
    });
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
    });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
    socket.setTimeout(2_000, () => {
      socket.destroy();
      resolve(text);
    });
  });

/** 起停一次性 HTTP 服务。 */
class Harness {
  public readonly server: McpHttpServer;
  public base = '';

  public constructor(config: McpHttpServerConfig = { host: '127.0.0.1', port: 0 }, extra: Partial<McpHttpServerOptions> = {}) {
    this.server = new McpHttpServer(optionsOf(extra), config, testHost);
  }

  public async start(): Promise<this> {
    const address = await this.server.listen();
    this.base = `http://127.0.0.1:${String(address.port)}`;
    return this;
  }

  public get port(): number {
    return Number(new URL(this.base).port);
  }

  public async stop(): Promise<void> {
    await this.server.close();
  }
}

describe('McpHttpServer：健康自述与 URL 解析兜底', () => {
  test('未注入 serverInfo：健康自述回落默认 name/version', async () => {
    const harness = await new Harness().start();
    try {
      const response = await fetch(`${harness.base}/mcp`);
      const body = (await response.json()) as { serverInfo?: { name?: string; version?: string } };
      assert.equal(body.serverInfo?.name, 'attestkern');
      assert.equal(body.serverInfo?.version, '0.1.0');
    } finally {
      await harness.stop();
    }
  });

  test('非法 Host 头：new URL 抛错 → 400 非法的请求 URL', async () => {
    const harness = await new Harness().start();
    try {
      const raw = await rawRequest(
        harness.port,
        'GET /mcp HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n',
      );
      assert.match(raw, /HTTP\/1\.1 400/u);
      assert.match(raw, /非法的请求 URL/u);
    } finally {
      await harness.stop();
    }
  });
});

describe('McpHttpServer：mcp-ctx-isolation 头形状', () => {
  test('无 params 的通知也能合并头（params 缺失分支）', async () => {
    const harness = await new Harness().start();
    try {
      const response = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'mcp-ctx-isolation': JSON.stringify({ taintLatticeLevel: 'TRUSTED_ONLY' }),
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: McpProtocol.NOTIFICATION_INITIALIZED }),
      });
      assert.equal(response.status, 202);
    } finally {
      await harness.stop();
    }
  });

  test('params._meta 是原始值：按空对象处理（随后由服务端按缺版本 400 级错误拒绝）', async () => {
    const harness = await new Harness().start();
    try {
      const body = {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: { name: 'echo', arguments: {}, _meta: 'not-an-object' },
      };
      const response = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/call', {
          'mcp-name': 'echo',
          'mcp-ctx-isolation': JSON.stringify({ taintLatticeLevel: 'TRUSTED_ONLY' }),
        }),
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
      const payload = (await response.json()) as { error?: { code?: number } };
      assert.equal(payload.error?.code, McpProtocol.ERROR_INVALID_PARAMS);
    } finally {
      await harness.stop();
    }
  });

  test('头值 JSON 数组：解不出对象 → 400', async () => {
    const harness = await new Harness().start();
    try {
      const response = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: modernHeaders('tools/call', {
          'mcp-name': 'echo',
          'mcp-ctx-isolation': '[1,2,3]',
        }),
        body: JSON.stringify(modern(22, 'tools/call', { name: 'echo', arguments: {} })),
      });
      assert.equal(response.status, 400);
    } finally {
      await harness.stop();
    }
  });
});

describe('McpHttpServer：鉴权兜底', () => {
  test('authorize 抛非 Error（字符串）：500 + request_failed', async () => {
    const harness = await new Harness({
      host: '127.0.0.1',
      port: 0,
      authorize: () => {
        throw 'attestkern-400a-authorize';
      },
    }).start();
    try {
      const response = await fetch(`${harness.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 32, method: 'tools/list', params: {} }),
      });
      assert.equal(response.status, 500);
      const body = (await response.json()) as { error?: { code?: number } };
      assert.equal(body.error?.code, McpProtocol.ERROR_INTERNAL);
    } finally {
      await harness.stop();
    }
  });
});
