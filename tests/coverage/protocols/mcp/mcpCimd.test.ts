/**
 * 覆盖率补测：`McpCimd`（Client ID Metadata Document 预检）。
 *
 * 断言口径：https 强制（回环 http 例外）、文档 client_id 逐字一致、redirect_uris 非空字符串数组、
 * `application_type` 与回调形态一致；全部失败路径 fail-closed 抛错。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpCimd } from '../../../../src/protocols/mcp/mcpCimd.ts';

/** 构造 JSON 响应。 */
const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** 注入固定响应并记录请求。 */
const fetchOf = (response: Response): { fetchImpl: typeof fetch; calls: URL[] } => {
  const calls: URL[] = [];
  const fetchImpl = (async (input: string | URL) => {
    calls.push(new URL(String(input)));
    return response;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
};

const CLIENT_ID = 'https://client.test/oauth/client-metadata.json';

test('resolve：完整元数据（含 client_name / token_endpoint_auth_method / application_type）', async () => {
  const { fetchImpl, calls } = fetchOf(
    jsonResponse({
      client_id: CLIENT_ID,
      redirect_uris: ['https://client.test/callback'],
      client_name: 'Cov Client',
      token_endpoint_auth_method: 'none',
      application_type: 'web',
    }),
  );
  const metadata = await McpCimd.resolve(CLIENT_ID, fetchImpl);
  assert.deepEqual(metadata, {
    clientId: CLIENT_ID,
    redirectUris: ['https://client.test/callback'],
    clientName: 'Cov Client',
    tokenEndpointAuthMethod: 'none',
    applicationType: 'web',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.href, CLIENT_ID);
});

test('resolve：可选字段缺省时不出现；application_type 缺省为 undefined', async () => {
  const { fetchImpl } = fetchOf(
    jsonResponse({ client_id: CLIENT_ID, redirect_uris: ['https://client.test/cb'] }),
  );
  const metadata = await McpCimd.resolve(CLIENT_ID, fetchImpl);
  assert.deepEqual(metadata, {
    clientId: CLIENT_ID,
    redirectUris: ['https://client.test/cb'],
  });
  assert.equal('clientName' in metadata, false);
  assert.equal('tokenEndpointAuthMethod' in metadata, false);
  assert.equal('applicationType' in metadata, false);
});

test('resolve：native + 回环回调合法', async () => {
  const { fetchImpl } = fetchOf(
    jsonResponse({
      client_id: CLIENT_ID,
      redirect_uris: ['http://127.0.0.1:9999/callback'],
      application_type: 'native',
    }),
  );
  const metadata = await McpCimd.resolve(CLIENT_ID, fetchImpl);
  assert.equal(metadata.applicationType, 'native');
});

test('resolve：HTTP 非 2xx / 非 JSON / 非对象 全部拒绝', async () => {
  const notOk = fetchOf(jsonResponse({}, 500));
  await assert.rejects(() => McpCimd.resolve(CLIENT_ID, notOk.fetchImpl), /CIMD 拉取失败: HTTP 500/);

  const notJson = fetchOf(new Response('not-json', { status: 200 }));
  await assert.rejects(() => McpCimd.resolve(CLIENT_ID, notJson.fetchImpl));

  const nullDoc = fetchOf(new Response('null', { status: 200 }));
  await assert.rejects(
    () => McpCimd.resolve(CLIENT_ID, nullDoc.fetchImpl),
    /CIMD 文档必须是 JSON 对象/,
  );
});

test('resolve：client_id 不一致 / redirect_uris 缺失或形态非法 全部拒绝', async () => {
  const mismatch = fetchOf(
    jsonResponse({ client_id: 'https://other.test/meta.json', redirect_uris: ['https://x.test/cb'] }),
  );
  await assert.rejects(() => McpCimd.resolve(CLIENT_ID, mismatch.fetchImpl), /client_id 与 URL 不一致/);

  const missingClientId = fetchOf(
    jsonResponse({ redirect_uris: ['https://ok.test/cb'] }),
  );
  await assert.rejects(
    () => McpCimd.resolve(CLIENT_ID, missingClientId.fetchImpl),
    /client_id 与 URL 不一致/,
  );

  const cases: readonly unknown[] = [
    { client_id: CLIENT_ID, redirect_uris: undefined },
    { client_id: CLIENT_ID, redirect_uris: [] },
    { client_id: CLIENT_ID, redirect_uris: ['https://ok.test/cb', 42] },
    { client_id: CLIENT_ID, redirect_uris: 'https://ok.test/cb' },
  ];
  for (const document of cases) {
    const { fetchImpl } = fetchOf(jsonResponse(document));
    await assert.rejects(
      () => McpCimd.resolve(CLIENT_ID, fetchImpl),
      /CIMD 文档缺少 redirect_uris/,
    );
  }
});

test('resolve：web 客户端不能用 loopback 回调；非法 application_type 拒绝', async () => {
  const webLoopback = fetchOf(
    jsonResponse({
      client_id: CLIENT_ID,
      redirect_uris: ['http://localhost:8080/cb'],
      application_type: 'web',
    }),
  );
  await assert.rejects(
    () => McpCimd.resolve(CLIENT_ID, webLoopback.fetchImpl),
    /application_type=web 不得使用 loopback/,
  );

  const badType = fetchOf(
    jsonResponse({
      client_id: CLIENT_ID,
      redirect_uris: ['https://ok.test/cb'],
      application_type: 'desktop',
    }),
  );
  await assert.rejects(
    () => McpCimd.resolve(CLIENT_ID, badType.fetchImpl),
    /application_type 必须是 native 或 web/,
  );
});

test('applicationTypeOf：缺省字段返回 undefined，native/web 原样返回', () => {
  assert.equal(McpCimd.applicationTypeOf(undefined, []), undefined);
  assert.equal(McpCimd.applicationTypeOf(null, []), undefined);
  assert.equal(McpCimd.applicationTypeOf('native', []), 'native');
  assert.equal(McpCimd.applicationTypeOf('web', ['https://ok.test/cb']), 'web');
  assert.throws(
    () => McpCimd.applicationTypeOf('web', ['http://127.0.0.1/cb']),
    /不得使用 loopback/,
  );
});

test('suggestApplicationType：含 loopback → native，否则 web', () => {
  assert.equal(McpCimd.suggestApplicationType(['http://127.0.0.1:1/cb']), 'native');
  assert.equal(McpCimd.suggestApplicationType(['http://localhost/cb']), 'native');
  assert.equal(McpCimd.suggestApplicationType(['https://app.test/cb']), 'web');
  assert.equal(McpCimd.suggestApplicationType([]), 'web');
  // IPv6 回环回调 `[::1]`：URL.hostname 带方括号，判定前须去括号。
  assert.equal(McpCimd.suggestApplicationType(['http://[::1]/cb']), 'native');
});

test('isLoopback：回环 + 非法 URL + 普通主机（IPv6 方括号见缺陷说明）', () => {
  assert.equal(McpCimd.isLoopback('http://localhost/cb'), true);
  assert.equal(McpCimd.isLoopback('http://127.0.0.1/cb'), true);
  // IPv6 回环：去方括号后按 `::1` 判定。
  assert.equal(McpCimd.isLoopback('http://[::1]/cb'), true);
  assert.equal(McpCimd.isLoopback('https://example.test/cb'), false);
  assert.equal(McpCimd.isLoopback('not a url'), false);
});

test('isCimd：https / localhost http / 127.0.0.1 http / IPv6 回环 http 合法', () => {
  assert.equal(McpCimd.isCimd('https://client.test/meta.json'), true);
  assert.equal(McpCimd.isCimd('http://localhost:3000/meta.json'), true);
  assert.equal(McpCimd.isCimd('http://127.0.0.1:3000/meta.json'), true);
  // client_id 的 IPv6 回环必须与 isLoopback() 同口径，不能只认字面主机。
  assert.equal(McpCimd.isCimd('http://[::1]:3000/meta.json'), true);
});

test('isCimd：非法 / 非 https / userinfo / 根路径 / dot-segment / fragment 全部拒绝', () => {
  const cases: readonly string[] = [
    'not a url',
    'http://client.test/meta.json',
    'https://user:pass@client.test/meta.json',
    'https://user@client.test/meta.json',
    'https://client.test/',
    'https://client.test',
    'https://client.test/a/../meta.json',
    'https://client.test/./meta.json',
    'https://client.test/meta.json#frag',
  ];
  for (const value of cases) {
    assert.equal(McpCimd.isCimd(value), false, value);
  }
});

test('resolve 的 fetch 选项：accept JSON + 禁跟随重定向 + 超时信号', async () => {
  const calls: RequestInit[] = [];
  const fetchImpl = (async (_input: string | URL, init?: RequestInit) => {
    calls.push(init ?? {});
    return jsonResponse({ client_id: CLIENT_ID, redirect_uris: ['https://ok.test/cb'] });
  }) as unknown as typeof fetch;
  await McpCimd.resolve(CLIENT_ID, fetchImpl);
  assert.equal(calls[0]?.redirect, 'error');
  assert.equal((calls[0]?.headers as Record<string, string>)['accept'], 'application/json');
  assert.ok(calls[0]?.signal instanceof AbortSignal);
});
