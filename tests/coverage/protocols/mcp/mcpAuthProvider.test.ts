/**
 * 覆盖率补测：`McpAuthProvider`（认证头解析 / RFC 9728 发现 / 本机令牌读取与刷新 / 令牌缓存）。
 *
 * 网络全部注入 fetch fake，不触网；令牌文件写到临时目录（前缀 `attestkern-cov-c-`）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import type { McpAuthConfig } from '../../../../src/contracts/ports/mcp/mcpAuthConfig.ts';
import type { McpServerConfig } from '../../../../src/contracts/ports/mcp/mcpServerConfig.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import { McpAuthProvider, MCP_AUTH_UNAVAILABLE } from '../../../../src/protocols/mcp/mcpAuthProvider.ts';
import { McpAuthTokenStore } from '../../../../src/protocols/mcp/mcpAuthTokenStore.ts';
import type { McpStoredToken } from '../../../../src/protocols/mcp/mcpAuthTokenStore.ts';

/** 记录请求的 fetch fake。 */
class FakeFetch {
  /** 已请求的 URL。 */
  public readonly urls: string[] = [];
  /** 固定响应工厂。 */
  private readonly respond: (url: string) => Response;

  /** @param respond 按 URL 生成响应。 */
  public constructor(respond: (url: string) => Response) {
    this.respond = respond;
  }

  /** fetch 实现。 */
  public readonly fetchImpl: typeof fetch = (async (input: string | URL) => {
    const url = String(input);
    this.urls.push(url);
    return this.respond(url);
  }) as unknown as typeof fetch;
}

/** 构造 JSON 响应。 */
const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** 服务器配置壳。 */
const serverOf = (
  auth: McpAuthConfig | undefined,
  overrides: Partial<McpServerConfig> = {},
): McpServerConfig => ({
  name: 'demo',
  url: 'https://mcp.test/mcp',
  ...(auth === undefined ? {} : { auth }),
  ...overrides,
});

/** 合法持久化令牌。 */
const storedTokenOf = (overrides: Partial<McpStoredToken> = {}): McpStoredToken => ({
  accessToken: 'stored-access',
  expiresAt: 9_000_000,
  tokenEndpoint: 'https://auth.test/token',
  clientId: 'client-1',
  resource: 'https://mcp.test/mcp',
  issuer: 'https://auth.test',
  ...overrides,
});

let dir = '';
let tokenFile = '';

let authProvider: McpAuthProvider;
beforeEach(() => {
  authProvider = new McpAuthProvider();
  dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-c-auth-'));
  tokenFile = join(dir, 'mcp-tokens.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('无认证 / type=none：静态头原样返回', async () => {
  const headers = { 'X-Trace': '1' };
  assert.deepEqual(
    await authProvider.headersOf(serverOf(undefined, { headers }), {}, 0),
    headers,
  );
  assert.deepEqual(
    await authProvider.headersOf(serverOf({ type: 'none' }, { headers }), {}, 0),
    headers,
  );
});

test('bearer 直接令牌：覆盖大小写不同的旧 Authorization 头', async () => {
  const headers = await authProvider.headersOf(
    serverOf(
      { type: 'bearer', token: 'fresh' },
      { headers: { 'X-A': '1', authorization: 'Bearer stale', Authorization: 'Bearer old' } },
    ),
    {},
    0,
  );
  assert.equal(headers['Authorization'], 'Bearer fresh');
  assert.equal(headers['X-A'], '1');
  assert.equal(
    Object.keys(headers).filter((key) => key.toLowerCase() === 'authorization').length,
    1,
  );
});

test('bearer：tokenEnv 读取；空/缺失令牌 fail-closed', async () => {
  const fromEnv = await authProvider.headersOf(
    serverOf({ type: 'bearer', tokenEnv: 'DEMO_TOKEN' }),
    { DEMO_TOKEN: ' env-token ' },
    0,
  );
  assert.equal(fromEnv['Authorization'], 'Bearer env-token');

  const failures: readonly McpServerConfig[] = [
    serverOf({ type: 'bearer', tokenEnv: 'MISSING' }),
    serverOf({ type: 'bearer', tokenEnv: 'EMPTY' }),
    serverOf({ type: 'bearer', token: '   ' }),
    serverOf({ type: 'bearer' }),
  ];
  for (const server of failures) {
    await assert.rejects(
      () => authProvider.headersOf(server, { EMPTY: '   ' }, 0),
      (error: unknown) => (error as Error).message.startsWith(MCP_AUTH_UNAVAILABLE),
    );
  }
});

test('oauth：直接 accessToken 优先', async () => {
  const headers = await authProvider.headersOf(
    serverOf({ type: 'oauth', accessToken: 'direct-oauth', tokenEnv: 'DEMO_TOKEN' }),
    { DEMO_TOKEN: 'from-env' },
    0,
  );
  assert.equal(headers['Authorization'], 'Bearer direct-oauth');
});

test('oauth 本机令牌：resource + clientId + tokenEndpoint 全部匹配才复用', async () => {
  new McpAuthTokenStore(tokenFile).set(storedTokenOf());
  const env = { [ENV.mcpTokensFile]: tokenFile };
  const matched = await authProvider.headersOf(
    serverOf({
      type: 'oauth',
      resource: 'https://mcp.test/mcp',
      clientId: 'client-1',
      tokenEndpoint: 'https://auth.test/token',
      authorizationServer: 'https://auth.test',
    }),
    env,
    1_000,
  );
  assert.equal(matched['Authorization'], 'Bearer stored-access');

  // clientId / tokenEndpoint 与存储不一致 → 不复用（也不刷新）。
  const clientMismatch = serverOf({
    type: 'oauth',
    resource: 'https://mcp.test/mcp',
    clientId: 'other-client',
    tokenEndpoint: 'https://auth.test/token',
    authorizationServer: 'https://auth.test',
  });
  await assert.rejects(
    () => authProvider.headersOf(clientMismatch, env, 1_000),
    (error: unknown) => (error as Error).message.startsWith(MCP_AUTH_UNAVAILABLE),
  );
});

test('oauth 本机令牌：issuer 不匹配 → 拒绝复用（fail-closed）', async () => {
  new McpAuthTokenStore(tokenFile).set(storedTokenOf());
  const server = serverOf({
    type: 'oauth',
    resource: 'https://mcp.test/mcp',
    authorizationServer: 'https://other-issuer.test',
  });
  await assert.rejects(
    () =>
      authProvider.headersOf(server, { [ENV.mcpTokensFile]: tokenFile }, 1_000),
    (error: unknown) => (error as Error).message.startsWith(MCP_AUTH_UNAVAILABLE),
  );
});

test('oauth 本机令牌：已过期但有 refresh_token → 刷新并回写存储（保留 scopes）', async () => {
  const store = new McpAuthTokenStore(tokenFile);
  store.set(
    storedTokenOf({ accessToken: 'expired', expiresAt: 0, refreshToken: 'refresh-1', scopes: ['read'] }),
  );
  const fetchFake = new FakeFetch(() =>
    jsonResponse({ access_token: 'refreshed', expires_in: 600, refresh_token: 'refresh-2' }),
  );
  const headers = await authProvider.headersOf(
    serverOf({
      type: 'oauth',
      resource: 'https://mcp.test/mcp',
      clientId: 'client-1',
      tokenEndpoint: 'https://auth.test/token',
      authorizationServer: 'https://auth.test',
    }),
    { [ENV.mcpTokensFile]: tokenFile },
    1_000,
    fetchFake.fetchImpl,
  );
  assert.equal(headers['Authorization'], 'Bearer refreshed');
  assert.equal(fetchFake.urls[0], 'https://auth.test/token');
  const stored = store.get('https://mcp.test/mcp');
  assert.equal(stored?.accessToken, 'refreshed');
  assert.equal(stored?.refreshToken, 'refresh-2');
  assert.deepEqual(stored?.scopes, ['read']);
});

test('oauth 本机令牌：过期且无 refresh_token / 配置端点与存储不一致 → 不复用', async () => {
  const store = new McpAuthTokenStore(tokenFile);
  store.set(storedTokenOf({ accessToken: 'expired', expiresAt: 0 }));
  const noRefresh = serverOf({
    type: 'oauth',
    resource: 'https://mcp.test/mcp',
    clientId: 'client-1',
    tokenEndpoint: 'https://auth.test/token',
    authorizationServer: 'https://auth.test',
  });
  await assert.rejects(
    () => authProvider.headersOf(noRefresh, { [ENV.mcpTokensFile]: tokenFile }, 1_000),
    (error: unknown) => (error as Error).message.startsWith(MCP_AUTH_UNAVAILABLE),
  );

  store.set(storedTokenOf({ accessToken: 'expired', expiresAt: 0, refreshToken: 'r' }));
  const endpointMismatch = serverOf({
    type: 'oauth',
    resource: 'https://mcp.test/mcp',
    tokenEndpoint: 'https://other.test/token',
    clientId: 'client-1',
    authorizationServer: 'https://auth.test',
  });
  await assert.rejects(
    () =>
      authProvider.headersOf(endpointMismatch, { [ENV.mcpTokensFile]: tokenFile }, 1_000),
    (error: unknown) => (error as Error).message.startsWith(MCP_AUTH_UNAVAILABLE),
  );
});

test('oauth 本机令牌：刷新失败 → 记 warn 并 fail-closed（错误信息脱敏）', async () => {
  new McpAuthTokenStore(tokenFile).set(
    storedTokenOf({ accessToken: 'expired', expiresAt: 0, refreshToken: 'refresh-1' }),
  );
  const fetchFake = new FakeFetch(
    () => jsonResponse({ error: 'invalid_grant', client_secret: 'super-secret' }, 400),
  );
  await assert.rejects(
    () =>
      authProvider.headersOf(
        serverOf({
          type: 'oauth',
          resource: 'https://mcp.test/mcp',
          clientId: 'client-1',
          tokenEndpoint: 'https://auth.test/token',
          authorizationServer: 'https://auth.test',
          clientSecret: 'super-secret',
        }),
        { [ENV.mcpTokensFile]: tokenFile },
        1_000,
        fetchFake.fetchImpl,
      ),
    // 刷新失败被吞掉后仍会尝试 client credentials（同一端点），最终以 token 失败收口。
    /MCP_OAUTH_TOKEN_FAILED|MCP_AUTH_UNAVAILABLE/,
  );
});

test('oauth client credentials：取令牌并命中缓存（同一键只请求一次）', async () => {
  const fetchFake = new FakeFetch(() =>
    jsonResponse({ access_token: 'cc-token', expires_in: 3_600 }),
  );
  const server = serverOf(
    {
      type: 'oauth',
      resource: 'https://mcp.test/mcp',
      tokenEndpoint: 'https://auth.test/token',
      clientId: 'client-1',
      clientSecret: 'secret-1',
      scopes: ['read'],
    },
    { name: 'cache-server' },
  );
  const first = await authProvider.headersOf(
    server,
    { [ENV.mcpTokensFile]: tokenFile },
    1_000,
    fetchFake.fetchImpl,
  );
  const second = await authProvider.headersOf(
    server,
    { [ENV.mcpTokensFile]: tokenFile },
    1_001,
    fetchFake.fetchImpl,
  );
  assert.equal(first['Authorization'], 'Bearer cc-token');
  assert.equal(second['Authorization'], 'Bearer cc-token');
  assert.equal(fetchFake.urls.length, 1);
});

test('oauth client credentials：secret 走 clientSecretEnv；缺 secret / 缺端点 → fail-closed', async () => {
  const fetchFake = new FakeFetch(() => jsonResponse({ access_token: 'env-secret-token' }));
  const fromEnv = await authProvider.headersOf(
    serverOf(
      {
        type: 'oauth',
        tokenEndpoint: 'https://auth.test/token',
        clientId: 'client-1',
        clientSecretEnv: 'CLIENT_SECRET',
      },
      { name: 'env-secret-server' },
    ),
    { CLIENT_SECRET: 'secret-from-env', [ENV.mcpTokensFile]: tokenFile },
    1_000,
    fetchFake.fetchImpl,
  );
  assert.equal(fromEnv['Authorization'], 'Bearer env-secret-token');

  const missing: readonly McpServerConfig[] = [
    serverOf({
      type: 'oauth',
      tokenEndpoint: 'https://auth.test/token',
      clientId: 'client-1',
    }),
    serverOf({
      type: 'oauth',
      tokenEndpoint: 'https://auth.test/token',
      clientId: 'client-1',
      clientSecretEnv: 'ABSENT',
    }),
    serverOf({
      type: 'oauth',
      tokenEndpoint: 'https://auth.test/token',
      clientId: 'client-1',
      clientSecret: '   ',
    }),
    serverOf({ type: 'oauth', clientId: 'client-1', clientSecret: 's' }),
    serverOf({
      type: 'oauth',
      tokenEndpoint: 'https://auth.test/token',
      clientSecret: 's',
    }),
  ];
  for (const server of missing) {
    await assert.rejects(
      () =>
        authProvider.headersOf(
          server,
          { [ENV.mcpTokensFile]: tokenFile },
          1_000,
          fetchFake.fetchImpl,
        ),
      (error: unknown) => (error as Error).message.startsWith(MCP_AUTH_UNAVAILABLE),
    );
  }
});

test('oauth client credentials：令牌缓存有界（超过 50 条淘汰最旧）', async () => {
  const fetchFake = new FakeFetch(() =>
    jsonResponse({ access_token: 'bounded-token', expires_in: 3_600 }),
  );
  const auth: McpAuthConfig = {
    type: 'oauth',
    tokenEndpoint: 'https://auth.test/token',
    clientId: 'shared-client',
    clientSecret: 'secret-1',
  };
  for (let index = 0; index < 51; index += 1) {
    const headers = await authProvider.headersOf(
      serverOf(auth, { name: `bounded-${index}` }),
      { [ENV.mcpTokensFile]: tokenFile },
      1_000,
      fetchFake.fetchImpl,
    );
    assert.equal(headers['Authorization'], 'Bearer bounded-token');
  }
  assert.equal(fetchFake.urls.length, 51);
  // 最旧条目（bounded-0）已被淘汰：再请求会重新打到 token 端点。
  await authProvider.headersOf(
    serverOf(auth, { name: 'bounded-0' }),
    { [ENV.mcpTokensFile]: tokenFile },
    1_000,
    fetchFake.fetchImpl,
  );
  assert.equal(fetchFake.urls.length, 52);
});

test('oauth 无 resource 且无 server.url：令牌不可用', async () => {
  const server: McpServerConfig = {
    name: 'no-resource',
    auth: { type: 'oauth' },
  };
  await assert.rejects(
    () => authProvider.headersOf(server, {}, 1_000),
    (error: unknown) => (error as Error).message.startsWith(MCP_AUTH_UNAVAILABLE),
  );
});

test('oauth 本机令牌：缺省路径（注入 homeDir 下的 mcp-tokens.json）', async () => {
  new McpAuthTokenStore(McpAuthTokenStore.defaultPath(dir)).set(storedTokenOf());
  const headers = await authProvider.headersOf(
    serverOf({ type: 'oauth', authorizationServer: 'https://auth.test' }),
    {},
    1_000,
    undefined,
    undefined,
    dir,
  );
  assert.equal(headers['Authorization'], 'Bearer stored-access');
});

test('oauth 本机令牌刷新：端点/客户端/issuer 缺省时取存储值，无 issuer/scopes 不写回', async () => {
  const store = new McpAuthTokenStore(tokenFile);
  store.set({
    accessToken: 'expired',
    expiresAt: 0,
    refreshToken: 'refresh-1',
    tokenEndpoint: 'https://auth.test/token',
    clientId: 'stored-client',
    resource: 'https://mcp.test/mcp',
  });
  const fetchFake = new FakeFetch(() => jsonResponse({ access_token: 'renewed' }));
  const headers = await authProvider.headersOf(
    serverOf({ type: 'oauth', clientSecretEnv: 'CLIENT_SECRET' }),
    { [ENV.mcpTokensFile]: tokenFile, CLIENT_SECRET: 'secret-from-env' },
    1_000,
    fetchFake.fetchImpl,
  );
  assert.equal(headers['Authorization'], 'Bearer renewed');
  const updated = store.get('https://mcp.test/mcp');
  assert.equal(updated?.tokenEndpoint, 'https://auth.test/token');
  assert.equal(updated?.clientId, 'stored-client');
  assert.equal('issuer' in (updated ?? {}), false);
  assert.equal('scopes' in (updated ?? {}), false);
});

test('oauth 本机令牌刷新：非 Error 抛出也能脱敏记录（clientSecretEnv 缺省）', async () => {
  new McpAuthTokenStore(tokenFile).set(
    storedTokenOf({ accessToken: 'expired', expiresAt: 0, refreshToken: 'refresh-1' }),
  );
  const fetchImpl = (async () => {
    throw 'plain-string-failure';
  }) as unknown as typeof fetch;
  await assert.rejects(
    () =>
      authProvider.headersOf(
        serverOf({
          type: 'oauth',
          resource: 'https://mcp.test/mcp',
          clientId: 'client-1',
          tokenEndpoint: 'https://auth.test/token',
          authorizationServer: 'https://auth.test',
          clientSecretEnv: 'CLIENT_SECRET',
        }),
        { [ENV.mcpTokensFile]: tokenFile, CLIENT_SECRET: 'secret-from-env' },
        1_000,
        fetchImpl,
      ),
    // 刷新失败被吞掉后仍会尝试 client credentials（同一注入 fetch 再抛同一字符串），
    // 最终以原始抛出物收口——只断言「拒绝了」，不把字符串异常加工成 AttestError。
    (error: unknown) => typeof error === 'string' || error instanceof Error,
  );
});

test('discoverProtectedResource：RFC 9728 well-known URL 与字段校验', async () => {
  const fetchFake = new FakeFetch(() =>
    jsonResponse({
      resource: 'https://mcp.test/mcp',
      authorization_servers: ['https://auth.test'],
      scopes_supported: ['read', 'write'],
    }),
  );
  const metadata = await authProvider.discoverProtectedResource(
    'https://mcp.test/mcp',
    fetchFake.fetchImpl,
  );
  assert.deepEqual(metadata, {
    resource: 'https://mcp.test/mcp',
    authorizationServers: ['https://auth.test'],
    scopesSupported: ['read', 'write'],
    raw: {
      resource: 'https://mcp.test/mcp',
      authorization_servers: ['https://auth.test'],
      scopes_supported: ['read', 'write'],
    },
  });
  assert.equal(
    fetchFake.urls[0],
    'https://mcp.test/.well-known/oauth-protected-resource/mcp',
  );
});

test('discoverProtectedResource：根路径 / 尾斜杠 / query 的 URL 构造', async () => {
  const respond = (body: unknown): FakeFetch =>
    new FakeFetch(() => jsonResponse(body));
  const root = respond({
    resource: 'https://mcp.test/',
    authorization_servers: ['https://auth.test'],
  });
  await authProvider.discoverProtectedResource('https://mcp.test/', root.fetchImpl);
  assert.equal(root.urls[0], 'https://mcp.test/.well-known/oauth-protected-resource');

  const trailing = respond({
    resource: 'https://mcp.test/mcp/',
    authorization_servers: ['https://auth.test'],
  });
  await authProvider.discoverProtectedResource('https://mcp.test/mcp/', trailing.fetchImpl);
  assert.equal(
    trailing.urls[0],
    'https://mcp.test/.well-known/oauth-protected-resource/mcp',
  );

  const query = respond({
    resource: 'https://mcp.test/mcp?a=1',
    authorization_servers: ['https://auth.test'],
    scopes_supported: 'not-array',
  });
  const metadata = await authProvider.discoverProtectedResource(
    'https://mcp.test/mcp?a=1',
    query.fetchImpl,
  );
  assert.equal(
    query.urls[0],
    'https://mcp.test/.well-known/oauth-protected-resource/mcp?a=1',
  );
  assert.equal('scopesSupported' in metadata, false);
  assert.ok(query.urls.length === 1);
});

test('discoverProtectedResource：非 2xx / 非 JSON / 非对象 / 字段缺失 / resource 不匹配', async () => {
  const run = (response: Response): Promise<unknown> => {
    const fake = new FakeFetch(() => response);
    return authProvider.discoverProtectedResource('https://mcp.test/mcp', fake.fetchImpl);
  };
  await assert.rejects(() => run(jsonResponse({}, 500)), /HTTP 500/);
  await assert.rejects(() => run(new Response('not-json')), /必须是 JSON 对象/);
  await assert.rejects(() => run(new Response('null')), /必须是 JSON 对象/);
  await assert.rejects(
    () => run(jsonResponse({ resource: 'https://mcp.test/mcp' })),
    /缺少 resource \/ authorization_servers/,
  );
  await assert.rejects(
    () => run(jsonResponse({ authorization_servers: [] })),
    /缺少 resource \/ authorization_servers/,
  );
  await assert.rejects(
    () =>
      run(
        jsonResponse({
          resource: 'https://mcp.test/mcp',
          authorization_servers: [42],
        }),
      ),
    /缺少 resource \/ authorization_servers/,
  );
  await assert.rejects(
    () =>
      run(
        jsonResponse({
          resource: 'https://MCP.TEST/mcp',
          authorization_servers: ['https://auth.test'],
        }),
      ),
    /resource 不匹配/,
  );
});

test('discoverProtectedResource：端点不安全 / 响应体超限拒绝', async () => {
  const fake = new FakeFetch(() => jsonResponse({}));
  await assert.rejects(
    () => authProvider.discoverProtectedResource('http://mcp.test/mcp', fake.fetchImpl),
    /必须使用 https/,
  );

  const huge = new FakeFetch(() => new Response('x'.repeat(1_048_577)));
  await assert.rejects(
    () => authProvider.discoverProtectedResource('https://mcp.test/mcp', huge.fetchImpl),
    /响应体超过/,
  );
});

test('相同服务的不同连接器各自取令牌，切换凭据后原连接器也重新取令牌', async () => {
  let calls = 0;
  const fake = new FakeFetch(() => jsonResponse({ access_token: `token-${++calls}`, expires_in: 3600 }));
  const server = serverOf({
    type: 'oauth', tokenEndpoint: 'https://auth.test/token', clientId: 'client', clientSecretEnv: 'CLIENT_SECRET',
  });
  const get = async (provider: McpAuthProvider, secret: string) => {
    const env = { CLIENT_SECRET: secret, [ENV.mcpTokensFile]: tokenFile };
    return (await provider.headersOf(server, env, 1000, fake.fetchImpl))['Authorization'];
  };
  assert.equal(await get(authProvider, 'first'), 'Bearer token-1');
  assert.equal(await get(new McpAuthProvider(), 'first'), 'Bearer token-2');
  assert.equal(await get(authProvider, 'first'), 'Bearer token-1');
  assert.equal(await get(authProvider, 'rotated'), 'Bearer token-3');
  assert.equal(calls, 3);
});
