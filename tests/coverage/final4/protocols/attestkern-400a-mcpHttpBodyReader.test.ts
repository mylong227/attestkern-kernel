/**
 * 覆盖率收口（attestkern-400a / protocols）：`McpHttpBodyReader` 的 chunked 超限路径。
 *
 * 走真实回环 server（`127.0.0.1:0`，不出网）：不带 `Content-Length` 的分块请求体在读取阶段
 * 触发 413，随后 `end` 事件再次落到 `settle`（`settled` 早返回）。
 */
import assert from 'node:assert/strict';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { describe, test } from 'vitest';

import type { ParsedHttpBody } from '../../../../src/protocols/mcp/mcpHttpServer/parsedHttpBody.ts';
import type { NormalizedHttpConfig } from '../../../../src/protocols/mcp/mcpHttpSupport/normalizedHttpConfig.ts';
import { McpHttpBodyReader } from '../../../../src/protocols/mcp/mcpHttpBodyReader.ts';

interface CapturedError {
  readonly status: number;
  readonly code: number;
}

/** 回环夹具：把 reader 挂到真实 http server 上。 */
class BodyHarness {
  public readonly errors: CapturedError[] = [];
  public readonly bodies: ParsedHttpBody[] = [];
  public readonly port: number;
  public readonly reader: McpHttpBodyReader;
  private readonly server: Server;

  private constructor(server: Server, port: number, config: NormalizedHttpConfig) {
    this.server = server;
    this.port = port;
    this.reader = new McpHttpBodyReader(config, (response, status, code) => {
      this.errors.push({ status, code });
      try {
        response.statusCode = status;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ code }));
      } catch {
        // 客户端已断开：写响应失败是预期行为。
      }
    });
  }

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

  public async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }
}

const configOf = (bodyLimitBytes = 16): NormalizedHttpConfig => ({
  host: '127.0.0.1',
  port: 0,
  path: '/mcp',
  bodyLimitBytes,
  readTimeoutMs: 2_000,
  corsOrigin: '',
  token: '',
});

/** 分块（无 Content-Length）发送超限请求体，返回服务端状态码。 */
const chunkedOverflow = (port: number, chunks: readonly string[]): Promise<number> =>
  new Promise<number>((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/mcp',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
      },
      (response: IncomingMessage) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      },
    );
    request.on('error', reject);
    for (const chunk of chunks) {
      request.write(chunk);
    }
    request.end();
  });

describe('McpHttpBodyReader：chunked 超限', () => {
  test('无 Content-Length 的分块超限：413，且后续 end 落回 settle 早返回', async () => {
    const harness = await BodyHarness.start(configOf());
    try {
      const status = await chunkedOverflow(harness.port, ['x'.repeat(12), 'y'.repeat(12), 'z'.repeat(12)]);
      assert.equal(status, 413);
      assert.equal(harness.bodies.length, 0);
      assert.equal(harness.errors[0]?.status, 413);
    } finally {
      await harness.close();
    }
  });

  test('分块但未超限：正常解析', async () => {
    const harness = await BodyHarness.start(configOf(4_096));
    try {
      const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const status = await chunkedOverflow(harness.port, [payload.slice(0, 10), payload.slice(10)]);
      assert.equal(status, 200);
      assert.equal(harness.bodies.length, 1);
    } finally {
      await harness.close();
    }
  });
});
