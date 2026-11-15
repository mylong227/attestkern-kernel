/**
 * CTA 请求上下文：并发隔离 + 带 `mcp-ctx-isolation` 头的 fetch。
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'vitest';

import { CtaRequestContext } from '../../src/kernel/security/ctaRequestContext.ts';
import { SafePort } from '../../src/kernel/util/safePort.ts';
import { MCP_CTX_ISOLATION_HEADER } from '../../src/contracts/ports/mcp/mcpProtocolTypes.ts';

test('CtaRequestContext：并发 async 上下文互不串台', async () => {
  const run = async (value: string): Promise<unknown> => {
    await Promise.resolve();
    return CtaRequestContext.run(value, async () => {
      await Promise.resolve();
      return CtaRequestContext.current();
    });
  };
  const [a, b] = await Promise.all([run('a'), run('b')]);
  assert.equal(a, 'a');
  assert.equal(b, 'b');
  assert.equal(CtaRequestContext.current(), undefined);
});

test('CtaRequestContext.fetch：自动附加 mcp-ctx-isolation 头', async () => {
  let received: string | undefined;
  const server = createServer((request, response) => {
    received = request.headers[MCP_CTX_ISOLATION_HEADER] as string | undefined;
    response.statusCode = 204;
    response.end();
  });
  const port = await SafePort.acquire('127.0.0.1');
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${String(port)}/`;
    const attestation = { ctaVersion: '1.0', taintLatticeLevel: 'TRUSTED_ONLY' };
    const response = await CtaRequestContext.run(attestation, () =>
      CtaRequestContext.fetch(url),
    );
    assert.equal(response.status, 204);
    assert.deepEqual(JSON.parse(received ?? 'null'), attestation);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error === undefined ? resolve() : reject(error))),
    );
  }
});
