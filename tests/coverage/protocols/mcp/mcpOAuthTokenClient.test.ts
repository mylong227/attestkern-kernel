/**
 * 覆盖率补测：`McpOAuthTokenClient`（client credentials / 授权码 + PKCE / refresh）。
 *
 * 断言口径：请求体字段正确、响应解析（TTL/token_type/refresh_token 缺省）、失败全部抛
 * `MCP_OAUTH_TOKEN_FAILED`、端点必须 https（回环 http 例外）。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import { McpOAuthTokenClient } from '../../../../src/protocols/mcp/mcpOAuthTokenClient.ts';

/** 记录请求的 fetch 替代物。 */
class CaptureFetch {
  /** 已捕获的请求。 */
  public readonly calls: { url: string; init: RequestInit }[] = [];
  /** 固定响应。 */
  private readonly response: Response;

  /** @param response 每次返回的响应。 */
  public constructor(response: Response) {
    this.response = response;
  }

  /** fetch 实现。 */
  public readonly fetchImpl: typeof fetch = (async (
    input: string | URL,
    init?: RequestInit,
  ) => {
    this.calls.push({ url: String(input), init: init ?? {} });
    return this.response;
  }) as unknown as typeof fetch;

  /** 解析首个请求的表单体。 */
  public bodyOf(index = 0): URLSearchParams {
    return new URLSearchParams(String(this.calls[index]?.init.body ?? ''));
  }
}

/** 令牌端点（https，避免触网——fetch 被注入）。 */
const TOKEN_ENDPOINT = 'https://auth.test/token';

/** 构造 JSON 响应。 */
const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

test('clientCredentials：表单字段 / resource / scope / 返回令牌', async () => {
  const capture = new CaptureFetch(
    jsonResponse({
      access_token: 'tok-1',
      expires_in: 120,
      token_type: 'Bearer',
      refresh_token: 'ref-1',
    }),
  );
  const token = await McpOAuthTokenClient.clientCredentials(
    {
      tokenEndpoint: TOKEN_ENDPOINT,
      clientId: 'client-1',
      clientSecret: 'secret-1',
      resource: 'https://mcp.test',
      scopes: ['read', 'write'],
      fetchImpl: capture.fetchImpl,
    },
    1_000,
  );
  assert.deepEqual(token, {
    accessToken: 'tok-1',
    expiresAt: 1_000 + 120_000,
    tokenType: 'Bearer',
    refreshToken: 'ref-1',
  });
  const body = capture.bodyOf();
  assert.equal(body.get('grant_type'), 'client_credentials');
  assert.equal(body.get('client_id'), 'client-1');
  assert.equal(body.get('client_secret'), 'secret-1');
  assert.equal(body.get('resource'), 'https://mcp.test');
  assert.equal(body.get('scope'), 'read write');
  assert.equal(capture.calls[0]?.init.method, 'POST');
  assert.equal(capture.calls[0]?.init.redirect, 'error');
  assert.equal(
    (capture.calls[0]?.init.headers as Record<string, string>)['content-type'],
    'application/x-www-form-urlencoded',
  );
});

test('clientCredentials：缺省 resource/scopes 不写表单；无 expires_in/token_type 走默认值', async () => {
  const capture = new CaptureFetch(jsonResponse({ access_token: 'tok-2' }));
  const token = await McpOAuthTokenClient.clientCredentials(
    {
      tokenEndpoint: TOKEN_ENDPOINT,
      clientId: 'client-1',
      clientSecret: 'secret-1',
      fetchImpl: capture.fetchImpl,
    },
    5_000,
  );
  assert.deepEqual(token, {
    accessToken: 'tok-2',
    expiresAt: 5_000 + 5 * 60 * 1000,
    tokenType: 'Bearer',
  });
  const body = capture.bodyOf();
  assert.equal(body.has('resource'), false);
  assert.equal(body.has('scope'), false);
});

test('authorizationCode：带/不带 client secret，PKCE verifier 必带', async () => {
  const withSecret = new CaptureFetch(jsonResponse({ access_token: 'at', expires_in: 60 }));
  await McpOAuthTokenClient.authorizationCode(
    {
      tokenEndpoint: TOKEN_ENDPOINT,
      clientId: 'client-1',
      code: 'code-1',
      redirectUri: 'http://127.0.0.1:1/callback',
      codeVerifier: 'verifier-1',
      clientSecret: 'secret-1',
      resource: 'https://mcp.test',
      fetchImpl: withSecret.fetchImpl,
    },
    0,
  );
  const body = withSecret.bodyOf();
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'code-1');
  assert.equal(body.get('redirect_uri'), 'http://127.0.0.1:1/callback');
  assert.equal(body.get('code_verifier'), 'verifier-1');
  assert.equal(body.get('client_secret'), 'secret-1');
  assert.equal(body.get('resource'), 'https://mcp.test');

  const publicClient = new CaptureFetch(jsonResponse({ access_token: 'at' }));
  await McpOAuthTokenClient.authorizationCode(
    {
      tokenEndpoint: TOKEN_ENDPOINT,
      clientId: 'client-1',
      code: 'code-1',
      redirectUri: 'http://127.0.0.1:1/callback',
      codeVerifier: 'verifier-1',
      clientSecret: '',
      fetchImpl: publicClient.fetchImpl,
    },
    0,
  );
  assert.equal(publicClient.bodyOf().has('client_secret'), false);
});

test('refresh：带/不带 secret，refresh_token 必带', async () => {
  const withSecret = new CaptureFetch(jsonResponse({ access_token: 'new' }));
  await McpOAuthTokenClient.refresh(
    {
      tokenEndpoint: TOKEN_ENDPOINT,
      clientId: 'client-1',
      refreshToken: 'ref-1',
      clientSecret: 'secret-1',
      resource: 'https://mcp.test',
      fetchImpl: withSecret.fetchImpl,
    },
    0,
  );
  const body = withSecret.bodyOf();
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), 'ref-1');
  assert.equal(body.get('client_secret'), 'secret-1');
  assert.equal(body.get('resource'), 'https://mcp.test');

  const publicClient = new CaptureFetch(jsonResponse({ access_token: 'new' }));
  await McpOAuthTokenClient.refresh(
    {
      tokenEndpoint: TOKEN_ENDPOINT,
      clientId: 'client-1',
      refreshToken: 'ref-1',
      fetchImpl: publicClient.fetchImpl,
    },
    0,
  );
  assert.equal(publicClient.bodyOf().has('client_secret'), false);
});

test('失败路径：HTTP 非 2xx / 非 JSON / 非对象 / 缺 access_token', async () => {
  const run = async (response: Response): Promise<unknown> => {
    const capture = new CaptureFetch(response);
    return McpOAuthTokenClient.clientCredentials(
      {
        tokenEndpoint: TOKEN_ENDPOINT,
        clientId: 'c',
        clientSecret: 's',
        fetchImpl: capture.fetchImpl,
      },
      0,
    );
  };
  const codeOf = async (response: Response): Promise<string> => {
    try {
      await run(response);
      assert.fail('必须抛出');
    } catch (error) {
      return String((error as { code?: unknown }).code);
    }
  };
  await assert.rejects(() => run(jsonResponse({}, 401)), /HTTP 401/);
  await assert.rejects(
    () => run(new Response('plain', { status: 200 })),
    /token endpoint 返回非 JSON/,
  );
  await assert.rejects(() => run(new Response('null', { status: 200 })), /必须是对象/);
  await assert.rejects(() => run(jsonResponse({ access_token: '' })), /缺少 access_token/);
  await assert.rejects(() => run(jsonResponse({ access_token: '   ' })), /缺少 access_token/);
  await assert.rejects(() => run(jsonResponse({ access_token: 42 })), /缺少 access_token/);
  // 码必须区分「网络故障」与「响应不符合协议」：HTTP 层 → NETWORK_ERROR，响应体层 → VERIFICATION_FAILED。
  assert.equal(await codeOf(jsonResponse({}, 500)), 'NETWORK_ERROR');
  assert.equal(await codeOf(new Response('plain', { status: 200 })), 'VERIFICATION_FAILED');
  assert.equal(await codeOf(jsonResponse({})), 'VERIFICATION_FAILED');
});

test('响应字段边界：过期时间非法走默认、token_type 空串回 Bearer、refresh_token 非字符串省略', async () => {
  const capture = new CaptureFetch(
    jsonResponse({ access_token: ' tok ', expires_in: -5, token_type: '', refresh_token: 7 }),
  );
  const token = await McpOAuthTokenClient.clientCredentials(
    {
      tokenEndpoint: TOKEN_ENDPOINT,
      clientId: 'c',
      clientSecret: 's',
      fetchImpl: capture.fetchImpl,
    },
    100,
  );
  assert.deepEqual(token, {
    accessToken: 'tok',
    expiresAt: 100 + 5 * 60 * 1000,
    tokenType: 'Bearer',
  });

  const nonFinite = new CaptureFetch(
    jsonResponse({ access_token: 'tok', expires_in: '120' }),
  );
  const token2 = await McpOAuthTokenClient.clientCredentials(
    {
      tokenEndpoint: TOKEN_ENDPOINT,
      clientId: 'c',
      clientSecret: 's',
      fetchImpl: nonFinite.fetchImpl,
    },
    0,
  );
  assert.equal(token2.expiresAt, 5 * 60 * 1000);
});

test('端点安全：非回环 http 与非法 URL 拒绝，回环 http 放行', async () => {
  const capture = new CaptureFetch(jsonResponse({ access_token: 'tok' }));
  const request = (endpoint: string): Promise<unknown> =>
    McpOAuthTokenClient.clientCredentials(
      { tokenEndpoint: endpoint, clientId: 'c', clientSecret: 's', fetchImpl: capture.fetchImpl },
      0,
    );
  await assert.rejects(() => request('http://auth.test/token'), /必须使用 https/);
  await assert.rejects(() => request('not a url'), /不是合法 URL/);
  const token = await request('http://127.0.0.1:9999/token');
  assert.equal((token as { accessToken: string }).accessToken, 'tok');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('缺省 fetch：三种授权都回落全局 fetch', async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    (async (input: string | URL) => {
      calls.push(String(input));
      return jsonResponse({ access_token: 'global' });
    }) as unknown as typeof fetch,
  );
  const endpoint = 'http://127.0.0.1:9999/token';
  const base = { tokenEndpoint: endpoint, clientId: 'c' } as const;
  const token = await McpOAuthTokenClient.clientCredentials(
    { ...base, clientSecret: 's', scopes: [] },
    0,
  );
  assert.equal(token.accessToken, 'global');
  const code = await McpOAuthTokenClient.authorizationCode(
    { ...base, code: 'c', redirectUri: 'http://127.0.0.1/cb', codeVerifier: 'v' },
    0,
  );
  assert.equal(code.accessToken, 'global');
  const refreshed = await McpOAuthTokenClient.refresh(
    { ...base, refreshToken: 'r' },
    0,
  );
  assert.equal(refreshed.accessToken, 'global');
  assert.equal(calls.length, 3);
});
