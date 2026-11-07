/** 网络外联守卫的 DNS 级复核（2026-11-07 审计 P1-12 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { NetworkEgressGuard } from '../../src/kernel/adapters/sandbox/networkEgressGuard.ts';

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
