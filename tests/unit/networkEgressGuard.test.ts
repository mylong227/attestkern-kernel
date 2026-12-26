/** 网络外联守卫的 DNS 级复核（2026-11-07 审计 P1-12 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createServer } from 'node:http';

import { NetworkEgressGuard } from '../../src/kernel/adapters/sandbox/networkEgressGuard.ts';
import { ConfigFieldGuard } from '../../src/kernel/config/configError/configFieldGuard.ts';

test('出口配置只接受合法模式、凭据和有效代理端口', () => {
  const validate = (options: Record<string, unknown>): void => ConfigFieldGuard.validateEnumFields({
    ssrfPolicy: { networkEgress: { allowedHosts: ['example.test'], ...options } },
  });
  for (const proxyPort of [undefined, 0, 1.5, 65536]) {
    assert.throws(() => validate({ mode: 'proxy', proxyPort }), /networkEgress/u);
  }
  for (const proxyPort of [1, 65535]) assert.doesNotThrow(() => validate({ mode: 'proxy', proxyPort }));
  assert.doesNotThrow(() => validate({ mode: 'guard' }));
  assert.throws(() => validate({ proxyToken: 'invalid' }), /networkEgress/u);
});

test('直接构建出口守卫时检查超时、端口和运行期代理令牌', () => {
  const allowedHosts = ['example.test'];
  for (const idleTimeoutMs of [-1, 2_147_483_648]) {
    assert.throws(() => new NetworkEgressGuard({ allowedHosts, idleTimeoutMs }), /networkEgress\.idleTimeoutMs/);
  }
  assert.throws(() => new NetworkEgressGuard({ allowedHosts, mode: 'proxy' }), /networkEgress\.proxyPort/);
  assert.throws(() => new NetworkEgressGuard({ allowedHosts, allowedPorts: [0] }), /networkEgress/);
  assert.throws(() => new NetworkEgressGuard({ allowedHosts, mode: 'proxy', proxyPort: 443 }), /proxyToken/);
  assert.doesNotThrow(() => new NetworkEgressGuard({
    allowedHosts, idleTimeoutMs: 0, mode: 'proxy', proxyPort: 443, proxyToken: 'a'.repeat(64),
  }));
});

test('字面量私网仍被拦截（白名单不能覆盖 SSRF）', () => {
  const guard = new NetworkEgressGuard({ allowedHosts: ['127.0.0.1', '169.254.169.254'] });
  assert.throws(() => guard.assertAllowed('http://127.0.0.1:8080/'), /SSRF/u);
  assert.throws(() => guard.assertAllowed('http://169.254.169.254/latest/meta-data'), /SSRF/u);
});

test('白名单域名解析到私网 IP 必须拒绝（DNS rebinding 面）', async () => {
  const guard = new NetworkEgressGuard({
    allowedHosts: ['example.com'],
    lookup: async () => ['192.168.1.10'],
  });
  await assert.rejects(guard.assertAllowedResolved('http://example.com/'), /域名解析命中私网/u);
});

test('白名单域名解析到公网 IP 放行；解析失败 fail-closed', async () => {
  const ok = new NetworkEgressGuard({
    allowedHosts: ['example.com'],
    lookup: async () => ['93.184.216.34'],
  });
  await ok.assertAllowedResolved('http://example.com/');

  const broken = new NetworkEgressGuard({
    allowedHosts: ['example.com'],
    lookup: async () => {
      throw new Error('dns down');
    },
  });
  await assert.rejects(broken.assertAllowedResolved('http://example.com/'), /域名解析命中私网|DNS/u);
});

test('wrapFetch 在发起真实请求前完成解析复核（拒绝时原 fetch 不被调用）', async () => {
  let called = 0;
  const guard = new NetworkEgressGuard({
    allowedHosts: ['example.com'],
    lookup: async () => ['10.0.0.5'],
  });
  const wrapped = guard.wrapFetch((async () => {
    called += 1;
    return new Response('ok');
  }) as typeof fetch);
  await assert.rejects(wrapped('http://example.com/'), /SSRF/u);
  assert.equal(called, 0, '拒绝必须在真实外联之前发生');
});
test('cross-origin redirects have no application authorization headers', async () => {
  const guard = new NetworkEgressGuard({
    allowedHosts: ['first.test', 'second.test'],
    lookup: async () => ['93.184.216.34'],
  });
  const requests: Request[] = [];
  const fetcher: typeof fetch = async (input) => {
    const request = new Request(input);
    requests.push(request);
    return requests.length === 1
      ? new Response(null, { status: 302, headers: { location: 'https://second.test/' } })
      : new Response('ok');
  };
  const result = await guard.wrapFetch(fetcher)(new Request('https://first.test/', {
    headers: { authorization: 'Bearer example', 'x-api-key': 'example' },
  }));
  assert.equal(await result.text(), 'ok');
  assert.equal(requests[0]?.headers.get('authorization'), 'Bearer example');
  assert.equal(requests[1]?.headers.has('authorization'), false);
  assert.equal(requests[1]?.headers.has('x-api-key'), false);
});
test('the approved address is used while the HTTP Host keeps the URL identity', async () => {
  const server = createServer((request, response) => response.end(request.headers.host));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address !== 'string');
    const guard = new NetworkEgressGuard({
      allowedHosts: ['approved.test'],
      blockPrivateRanges: false,
      lookup: async () => ['127.0.0.1'],
    });
    const response = await guard.wrapFetch(globalThis.fetch)(`http://approved.test:${address.port}/`);
    assert.equal(await response.text(), `approved.test:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
