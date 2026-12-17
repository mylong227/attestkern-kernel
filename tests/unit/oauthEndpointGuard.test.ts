/** OAuth 端点安全守卫（2026-11-07 审计 P1-16 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { OAuthEndpointGuard } from '../../src/protocols/mcp/oauthEndpointGuard.ts';

test('assertSecure：明文 http 非回环一律拒绝（client_secret 不出网）', () => {
  OAuthEndpointGuard.assertSecure('https://auth.example.com/token', 'token endpoint');
  // 回环 http 仅限本机开发。
  OAuthEndpointGuard.assertSecure('http://127.0.0.1:8080/token', 'token endpoint');
  OAuthEndpointGuard.assertSecure('http://localhost:8080/token', 'token endpoint');
  assert.throws(
    () => OAuthEndpointGuard.assertSecure('http://auth.example.com/token', 'token endpoint'),
    /必须使用 https/u,
  );
  assert.throws(() => OAuthEndpointGuard.assertSecure('not a url', 'token endpoint'), /合法 URL/u);
});

test('assertBodyWithinLimit：超过 1 MiB 的发现响应被拒', () => {
  OAuthEndpointGuard.assertBodyWithinLimit('{"ok":true}', '元数据');
  assert.throws(
    () =>
      OAuthEndpointGuard.assertBodyWithinLimit(
        'x'.repeat(OAuthEndpointGuard.MAX_RESPONSE_BYTES + 1),
        '元数据',
      ),
    /响应体超过/u,
  );
});

test('空响应可以读取，超限取消失败不掩盖原始体积错误', async () => {
  assert.equal(await OAuthEndpointGuard.readText(new Response(null), 'empty'), '');
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new Uint8Array(OAuthEndpointGuard.MAX_RESPONSE_BYTES + 1)),
    cancel: () => { throw new Error('cancel failed'); },
  });
  await assert.rejects(OAuthEndpointGuard.readText(new Response(stream), 'large'), /响应体超过/u);
});

test('readText：声明长度/流式超限都在读取阶段拒绝（CR2 M6）', async () => {
  const declared = new Response(null, {
    headers: { 'content-length': String(OAuthEndpointGuard.MAX_RESPONSE_BYTES + 1) },
  });
  await assert.rejects(() => OAuthEndpointGuard.readText(declared, '元数据'), /声明长度/u);

  const oversized = new Response('x'.repeat(OAuthEndpointGuard.MAX_RESPONSE_BYTES + 1));
  await assert.rejects(() => OAuthEndpointGuard.readText(oversized, '元数据'), /响应体超过|流式读取中止/u);

  assert.equal(await OAuthEndpointGuard.readText(new Response('{"ok":true}'), '元数据'), '{"ok":true}');
});
