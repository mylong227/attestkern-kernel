/**
 * MCP CTA 请求上下文端口实现：并发隔离 + 带 `mcp-ctx-isolation` 头的 fetch（阶段3步骤3.4-c3-e）。
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'vitest';

import { McpCtaContext } from '../../src/kernel/composition/mcpCtaContext.ts';
import { NoopMcpCtaContext } from '../../src/contracts/ports/mcp/noopMcpCtaContext.ts';
import { SafePort } from '../../src/kernel/workbench/safePort.ts';
import { SafePortProbe } from '../../src/kernel/workbench/safePortProbe.ts';
import { MCP_CTX_ISOLATION_HEADER } from '../../src/contracts/ports/mcp/mcpProtocolTypes.ts';

test('McpCtaContext：并发 async 上下文互不串台', async () => {
  const ctx = new McpCtaContext();
  const received: string[] = [];
  const server = createServer((request, response) => {
    received.push(request.headers[MCP_CTX_ISOLATION_HEADER] as string | undefined ?? 'none');
    response.statusCode = 204;
    response.end();
  });
  const port = await new SafePort(new SafePortProbe().allocate).acquire('127.0.0.1');
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${String(port)}/`;
    const fetchUnder = async (mark: string): Promise<void> => {
      await ctx.run({ mark }, async () => {
        await Promise.resolve(); // 让两个上下文交错
        await ctx.fetch(url);
      });
    };
    await Promise.all([fetchUnder('alpha'), fetchUnder('beta')]);
    assert.deepEqual(received.sort(), ['{"mark":"alpha"}', '{"mark":"beta"}']);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error === undefined ? resolve() : reject(error))),
    );
  }
});

test('McpCtaContext.fetch：当前上下文有信封时附加 mcp-ctx-isolation 头', async () => {
  const ctx = new McpCtaContext();
  let received: string | undefined;
  const server = createServer((request, response) => {
    received = request.headers[MCP_CTX_ISOLATION_HEADER] as string | undefined;
    response.statusCode = 204;
    response.end();
  });
  const port = await new SafePort(new SafePortProbe().allocate).acquire('127.0.0.1');
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${String(port)}/`;
    const attestation = { ctaVersion: '1.0', taintLatticeLevel: 'TRUSTED_ONLY' };
    const response = await ctx.run(attestation, () => ctx.fetch(url));
    assert.equal(response.status, 204);
    assert.deepEqual(JSON.parse(received ?? 'null'), attestation);
    // 上下文外 fetch 不带头（无信封直连）
    const bare = await ctx.fetch(url);
    assert.equal(bare.status, 204);
    assert.equal(received, undefined);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error === undefined ? resolve() : reject(error))),
    );
  }
});

test('NoopMcpCtaContext：run 直接执行、fetch 不加头（无信封直连）', async () => {
  const ctx = new NoopMcpCtaContext();
  assert.equal(ctx.run('x', () => 42), 42);
  let received: string | undefined;
  const server = createServer((request, response) => {
    received = request.headers[MCP_CTX_ISOLATION_HEADER] as string | undefined;
    response.statusCode = 204;
    response.end();
  });
  const port = await new SafePort(new SafePortProbe().allocate).acquire('127.0.0.1');
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  try {
    await ctx.run({ cta: 'ignored' }, () => ctx.fetch(`http://127.0.0.1:${String(port)}/`));
    assert.equal(received, undefined);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error === undefined ? resolve() : reject(error))),
    );
  }
});
