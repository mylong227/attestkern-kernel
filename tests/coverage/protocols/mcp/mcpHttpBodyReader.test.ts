/**
 * 覆盖率补测：`McpHttpBodyReader`（Streamable HTTP 请求体预检/读取/解析）。
 *
 * 外部进程与网络全部用**本地回环 fake**：测试自己在 `127.0.0.1:0` 起 http server 注入
 * IncomingMessage/ServerResponse，客户端只连本机临时端口，不出网；每个用例结束都 close。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { test } from 'vitest';

import type { ParsedHttpBody } from '../../../../src/protocols/mcp/mcpHttpServer/parsedHttpBody.ts';
import type { NormalizedHttpConfig } from '../../../../src/protocols/mcp/mcpHttpSupport/normalizedHttpConfig.ts';
import { McpHttpBodyReader } from '../../../../src/protocols/mcp/mcpHttpBodyReader.ts';

/** 捕获到的错误响应。 */
interface CapturedError {
  readonly status: number;
  readonly code: number;
  readonly message: string;
}

/** 本地回环夹具：把 reader 挂到真实 http server 上。 */
class BodyHarness {
  /** 捕获的错误响应。 */
  public readonly errors: CapturedError[] = [];
  /** 成功解析的请求体。 */
  public readonly bodies: ParsedHttpBody[] = [];
  /** 底层 server（供 close）。 */
  private readonly server: Server;
  /** 被测 reader。 */
  public readonly reader: McpHttpBodyReader;
  /** 实际监听端口。 */
  public readonly port: number;

  /** @param server 已监听 server。 */
  private constructor(server: Server, port: number, config: NormalizedHttpConfig) {
    this.server = server;
    this.port = port;
    this.reader = new McpHttpBodyReader(config, (response, status, code, message) => {
      this.errors.push({ status, code, message });
      try {
        response.statusCode = status;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ code, message }));
      } catch {
        // 客户端已断开（aborted 用例）：响应写不出去是预期行为。
      }
    });
  }

  /** 起一个只在 127.0.0.1:0 监听的本机 server。 */
  public static async start(config: NormalizedHttpConfig): Promise<BodyHarness> {
    let harness: BodyHarness;
    const server = createServer((request, response) => {
      void (async () => {
        if (!harness.reader.preflightMedia(request, response)) return;
        const parsed = await harness.reader.readJsonBody(request, response);
        if (parsed !== undefined) {
          harness.bodies.push(parsed);
          response.statusCode = 200;
          response.end('accepted');
        }
      })();
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    harness = new BodyHarness(server, address.port, config);
    return harness;
  }

  /** 关闭 server。 */
  public async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }
}

/** 默认配置（请求体上限 512 字节，读取超时 150ms）。 */
const configOf = (overrides: Partial<NormalizedHttpConfig> = {}): NormalizedHttpConfig => ({
  host: '127.0.0.1',
  port: 0,
  path: '/mcp',
  bodyLimitBytes: 512,
  readTimeoutMs: 150,
  corsOrigin: 'loopback',
  token: '',
  ...overrides,
});

/** 发一个 POST（body 由调用方给，缺省空体）。 */
const post = (
  port: number,
  headers: Record<string, string>,
  body = '',
): Promise<{ status: number; text: string }> =>
  new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port, path: '/', method: 'POST', headers },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
        });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, text }));
      },
    );
    request.on('error', reject);
    request.end(body);
  });

/** 轮询等待条件成立（避免固定 sleep 抖动）。 */
const waitFor = async (predicate: () => boolean, timeoutMs = 2_000): Promise<void> => {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test('preflightMedia：Content-Type 非 JSON → 415', async () => {
  const harness = await BodyHarness.start(configOf());
  try {
    const result = await post(harness.port, { 'content-type': 'text/plain', accept: '*/*' });
    assert.equal(result.status, 415);
    assert.equal(harness.errors[0]?.code, McpHttpBodyReader.ERROR_INVALID_REQUEST);
    assert.match(harness.errors[0]?.message ?? '', /Content-Type 必须是 application\/json/u);
    assert.equal(harness.bodies.length, 0);
  } finally {
    await harness.close();
  }
});

test('preflightMedia：Accept 不允许 JSON/SSE → 406；允许则放行', async () => {
  const harness = await BodyHarness.start(configOf());
  try {
    const rejected = await post(harness.port, {
      'content-type': 'application/json',
      accept: 'image/png',
    });
    assert.equal(rejected.status, 406);
    assert.match(harness.errors[0]?.message ?? '', /Accept 必须允许/u);

    const accepted = await post(
      harness.port,
      { 'content-type': 'application/json', accept: 'text/event-stream' },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    );
    assert.equal(accepted.status, 200);
    assert.equal(accepted.text, 'accepted');
  } finally {
    await harness.close();
  }
});

test('preflightMedia：Content-Length 超限 → 413（不读体）', async () => {
  const harness = await BodyHarness.start(configOf({ bodyLimitBytes: 64 }));
  try {
    const body = 'x'.repeat(1_000);
    const result = await post(
      harness.port,
      {
        'content-type': 'application/json',
        accept: 'application/json',
        'content-length': String(body.length),
      },
      body,
    );
    assert.equal(result.status, 413);
    assert.match(harness.errors[0]?.message ?? '', /超过 64 字节上限/u);
  } finally {
    await harness.close();
  }
});

test('readJsonBody：单条请求 / 通知 / 批量数组', async () => {
  const harness = await BodyHarness.start(configOf());
  try {
    const single = await post(
      harness.port,
      { 'content-type': 'application/json', accept: 'application/json' },
      JSON.stringify({ jsonrpc: '2.0', id: 'a', method: 'ping' }),
    );
    assert.equal(single.status, 200);
    assert.equal(harness.bodies[0]?.batch, false);
    assert.equal(harness.bodies[0]?.messages.length, 1);

    const notification = await post(
      harness.port,
      { 'content-type': 'application/json; charset=utf-8', accept: 'application/*' },
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    );
    assert.equal(notification.status, 200);
    assert.equal(harness.bodies[1]?.messages.length, 1);

    const batch = await post(
      harness.port,
      { 'content-type': 'application/json', accept: '*/*' },
      JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
      ]),
    );
    assert.equal(batch.status, 200);
    assert.equal(harness.bodies[2]?.batch, true);
    assert.equal(harness.bodies[2]?.messages.length, 2);
  } finally {
    await harness.close();
  }
});

test('readJsonBody：JSON 解析失败 → 400（-32700）', async () => {
  const harness = await BodyHarness.start(configOf());
  try {
    const result = await post(
      harness.port,
      { 'content-type': 'application/json', accept: 'application/json' },
      '{oops',
    );
    assert.equal(result.status, 400);
    assert.equal(harness.errors[0]?.code, McpHttpBodyReader.ERROR_PARSE);
    assert.match(harness.errors[0]?.message ?? '', /无法解析 JSON 请求体/u);
  } finally {
    await harness.close();
  }
});

test('readJsonBody：非 JSON-RPC / 空批量 / 非法批量 → 400（-32600）', async () => {
  const harness = await BodyHarness.start(configOf());
  try {
    const cases: readonly string[] = [
      JSON.stringify({ hello: 'world' }),
      JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'ping' }),
      '[]',
      JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }, 42]),
    ];
    for (const body of cases) {
      const result = await post(
        harness.port,
        { 'content-type': 'application/json', accept: 'application/json' },
        body,
      );
      assert.equal(result.status, 400, body);
    }
    assert.equal(harness.errors.length, cases.length);
    for (const error of harness.errors) {
      assert.equal(error.code, McpHttpBodyReader.ERROR_INVALID_REQUEST);
      assert.match(error.message, /合法的 JSON-RPC 请求/u);
    }
  } finally {
    await harness.close();
  }
});

test('readJsonBody：批量数组里出现 subscriptions/listen → 400', async () => {
  const harness = await BodyHarness.start(configOf());
  try {
    const result = await post(
      harness.port,
      { 'content-type': 'application/json', accept: 'application/json' },
      JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'subscriptions/listen', params: {} },
      ]),
    );
    assert.equal(result.status, 400);
    assert.match(harness.errors[0]?.message ?? '', /subscriptions\/listen 必须是单独请求/u);

    const single = await post(
      harness.port,
      { 'content-type': 'application/json', accept: 'application/json' },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscriptions/listen', params: {} }),
    );
    assert.equal(single.status, 200);
  } finally {
    await harness.close();
  }
});

test('readBody：流式超过上限 → 413（无 Content-Length 时按累计字节判断）', async () => {
  const harness = await BodyHarness.start(configOf({ bodyLimitBytes: 64 }));
  try {
    const result = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        {
          host: '127.0.0.1',
          port: harness.port,
          path: '/',
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
        },
        (response) => resolve(response.statusCode ?? 0),
      );
      request.on('error', reject);
      // 分两次 write ⇒ 未声明 Content-Length，服务端走「累计字节」判断。
      request.write('z'.repeat(100));
      request.end('z'.repeat(100));
    });
    assert.equal(result, 413);
    assert.equal(harness.errors[0]?.status, 413);
    assert.match(harness.errors[0]?.message ?? '', /超过 64 字节上限/u);
  } finally {
    await harness.close();
  }
});

test('readBody：请求流 error 事件 → 400（读取失败）', async () => {
  const errors: CapturedError[] = [];
  const reader = new McpHttpBodyReader(configOf(), (_response, status, code, message) => {
    errors.push({ status, code, message });
  });
  const request = Object.assign(new EventEmitter(), {
    headers: {},
    resume: () => undefined,
  }) as unknown as IncomingMessage;
  const response = {
    statusCode: 0,
    setHeader: () => undefined,
    end: () => undefined,
  } as unknown as ServerResponse;
  const pending = reader.readJsonBody(request, response);
  request.emit('error', new Error('socket boom'));
  const result = await pending;
  assert.equal(result, undefined);
  assert.equal(errors[0]?.status, 400);
  assert.match(errors[0]?.message ?? '', /读取请求体失败：socket boom/u);
});

test('readBody：读取超时 → 408', async () => {
  const harness = await BodyHarness.start(configOf({ readTimeoutMs: 100 }));
  try {
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        {
          host: '127.0.0.1',
          port: harness.port,
          path: '/',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            'content-length': '100',
          },
        },
        (response) => {
          resolve(response.statusCode ?? 0);
          request.destroy();
        },
      );
      request.on('error', reject);
      request.write('{"jsonrpc":');
    });
    assert.equal(status, 408);
    assert.equal(harness.errors[0]?.status, 408);
    assert.match(harness.errors[0]?.message ?? '', /读取请求体超时/u);
  } finally {
    await harness.close();
  }
});

test('readBody：客户端中途断开 → 400（服务端仍存活）', async () => {
  const harness = await BodyHarness.start(configOf());
  try {
    const request = httpRequest({
      host: '127.0.0.1',
      port: harness.port,
      path: '/',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'content-length': '100',
      },
    });
    request.on('error', () => undefined);
    await new Promise<void>((resolve) => {
      request.once('socket', () => {
        request.write('{"jsonrpc":');
        setTimeout(() => {
          request.destroy();
          resolve();
        }, 30);
      });
    });
    await waitFor(() => harness.errors.length > 0);
    assert.equal(harness.errors[0]?.status, 400);
    assert.match(harness.errors[0]?.message ?? '', /客户端在请求体读完前断开/u);

    const healthy = await post(
      harness.port,
      { 'content-type': 'application/json', accept: 'application/json' },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    );
    assert.equal(healthy.status, 200);
  } finally {
    await harness.close();
  }
});
