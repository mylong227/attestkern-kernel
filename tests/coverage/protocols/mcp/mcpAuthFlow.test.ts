/**
 * 覆盖率补测：`McpAuthFlow`（授权码 + PKCE 回环流程）。
 *
 * 外部网络全部本地化：令牌端点与回调都是 `127.0.0.1:0` 上的 fake http server，
 * 授权 URL 只是被 `onAuthorizeUrl` 捕获后由测试自己访问回环回调，不出网；用完即 close。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { mcpAuthorization } from '../../../../src/protocols/mcp/mcpAuthorization.ts';
import { McpAuthFlow } from '../../../../src/protocols/mcp/mcpAuthFlow.ts';
import { McpAuthTokenStore } from '../../../../src/protocols/mcp/mcpAuthTokenStore.ts';

/** 本地 fake 令牌端点。 */
class TokenEndpoint {
  /** 收到的 token 请求体。 */
  public readonly bodies: string[] = [];
  /** 底层 server。 */
  private readonly server: Server;
  /** 监听端口。 */
  public readonly port: number;

  /** @param server 已监听 server。 */
  private constructor(server: Server, port: number) {
    this.server = server;
    this.port = port;
  }

  /** 起一个只响应 JSON 令牌的本地端点（可关掉 refresh_token 以覆盖缺省分支）。 */
  public static async start(includeRefreshToken = true): Promise<TokenEndpoint> {
    let endpoint: TokenEndpoint;
    const server = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => {
        body += chunk;
      });
      request.on('end', () => {
        endpoint.bodies.push(body);
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            access_token: 'flow-token',
            expires_in: 600,
            token_type: 'Bearer',
            ...(includeRefreshToken ? { refresh_token: 'flow-refresh' } : {}),
          }),
        );
      });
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
    endpoint = new TokenEndpoint(server, address.port);
    return endpoint;
  }

  /** 授权端点 URL（流程只把它拼进授权链接，不发请求）。 */
  public get authorizeUrl(): string {
    return `http://127.0.0.1:${String(this.port)}/authorize`;
  }

  /** 令牌端点 URL。 */
  public get tokenUrl(): string {
    return `http://127.0.0.1:${String(this.port)}/token`;
  }

  /** 关闭。 */
  public async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }
}

/** 取一个当前空闲的回环端口（用于需要固定 port 的用例）。 */
const freePort = async (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('no port'));
        return;
      }
      const port = address.port;
      probe.close(() => resolve(port));
    });
  });

/** 解析授权 URL 并延迟访问回环回调（等流程挂上 request 监听）。 */
const answerCallback = (
  authorizeUrl: string,
  extra: (state: string) => string,
  delayMs = 30,
): void => {
  const url = new URL(authorizeUrl);
  const redirectUri = url.searchParams.get('redirect_uri');
  const state = url.searchParams.get('state') ?? '';
  setTimeout(() => {
    void fetch(`${String(redirectUri)}?${extra(state)}`).catch(() => undefined);
  }, delayMs);
};

/** 取回调地址与 state（多步回调用例自己编排时序）。 */
const callbackPartsOf = (authorizeUrl: string): { redirectUri: string; state: string } => {
  const url = new URL(authorizeUrl);
  return {
    redirectUri: url.searchParams.get('redirect_uri') ?? '',
    state: url.searchParams.get('state') ?? '',
  };
};

let dir = '';
let tokenFile = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-c-flow-'));
  tokenFile = join(dir, 'mcp-tokens.json');
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

test('完整授权：授权 URL 参数 + 回调 code/state/iss → 换令牌并持久化', async () => {
  const endpoint = await TokenEndpoint.start();
  const store = new McpAuthTokenStore(tokenFile);
  try {
    const authorizeUrls: string[] = [];
    const stored = await McpAuthFlow.run({
      authorizeUrl: endpoint.authorizeUrl,
      tokenUrl: endpoint.tokenUrl,
      clientId: 'plain-client',
      resource: 'https://mcp.test/mcp',
      scopes: ['read', 'write'],
      now: 1_000,
      tokenStore: store,
      onAuthorizeUrl: (url) => {
        authorizeUrls.push(url);
        answerCallback(url, (state) => `code=code-1&state=${state}&iss=${encodeURIComponent(new URL(endpoint.tokenUrl).origin)}`);
      },
    }, testHost);
    assert.equal(authorizeUrls.length, 1);
    const authorize = new URL(authorizeUrls[0] ?? '');
    assert.equal(authorize.searchParams.get('response_type'), 'code');
    assert.equal(authorize.searchParams.get('client_id'), 'plain-client');
    assert.equal(authorize.searchParams.get('scope'), 'read write');
    assert.equal(authorize.searchParams.get('resource'), 'https://mcp.test/mcp');
    assert.match(authorize.searchParams.get('redirect_uri') ?? '', /^http:\/\/127\.0\.0\.1:\d+\/callback$/u);

    assert.equal(stored.accessToken, 'flow-token');
    assert.equal(stored.refreshToken, 'flow-refresh');
    assert.equal(stored.expiresAt, 1_000 + 600_000);
    assert.deepEqual(stored.scopes, ['read', 'write']);
    assert.equal(stored.issuer, new URL(endpoint.authorizeUrl).origin);
    assert.deepEqual(store.get('https://mcp.test/mcp'), stored);

    const body = new URLSearchParams(endpoint.bodies[0] ?? '');
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('code'), 'code-1');
    assert.equal(body.get('client_id'), 'plain-client');
    assert.equal(body.get('code_verifier')?.length, 43);
  } finally {
    await endpoint.close();
  }
});

test('缺省 tokenStore 时写入 ATTESTKERN_MCP_TOKENS_FILE 指向的存储', async () => {
  const endpoint = await TokenEndpoint.start();
  const previous = process.env['ATTESTKERN_MCP_TOKENS_FILE'];
  process.env['ATTESTKERN_MCP_TOKENS_FILE'] = tokenFile;
  try {
    const stored = await McpAuthFlow.run({
      authorizeUrl: endpoint.authorizeUrl,
      tokenUrl: endpoint.tokenUrl,
      clientId: 'plain-client',
      resource: 'https://mcp.test/default-store',
      onAuthorizeUrl: (url) => {
        answerCallback(url, (state) => `code=c&state=${state}`);
      },
    }, testHost);
    assert.equal(stored.accessToken, 'flow-token');
    assert.equal(
      new McpAuthTokenStore(tokenFile).get('https://mcp.test/default-store')?.accessToken,
      'flow-token',
    );
  } finally {
    if (previous === undefined) delete process.env['ATTESTKERN_MCP_TOKENS_FILE'];
    else process.env['ATTESTKERN_MCP_TOKENS_FILE'] = previous;
    await endpoint.close();
  }
});

test('缺省 tokenStore 且无 ATTESTKERN_MCP_TOKENS_FILE：写入 ATTESTKERN_HOME 缺省路径；无 refresh 不写该字段', async () => {
  const endpoint = await TokenEndpoint.start(false);
  const previousHome = process.env['ATTESTKERN_HOME'];
  const previousFile = process.env['ATTESTKERN_MCP_TOKENS_FILE'];
  process.env['ATTESTKERN_HOME'] = dir;
  delete process.env['ATTESTKERN_MCP_TOKENS_FILE'];
  try {
    const stored = await McpAuthFlow.run({
      authorizeUrl: endpoint.authorizeUrl,
      tokenUrl: endpoint.tokenUrl,
      clientId: 'plain-client',
      resource: 'https://mcp.test/home-store',
      onAuthorizeUrl: (url) => {
        answerCallback(url, (state) => `code=c&state=${state}`);
      },
    }, testHost);
    assert.equal('refreshToken' in stored, false);
    const persisted = new McpAuthTokenStore(join(dir, 'mcp-tokens.json')).get(
      'https://mcp.test/home-store',
    );
    assert.equal(persisted?.accessToken, 'flow-token');
    assert.equal('refreshToken' in (persisted ?? {}), false);
  } finally {
    if (previousHome === undefined) delete process.env['ATTESTKERN_HOME'];
    else process.env['ATTESTKERN_HOME'] = previousHome;
    if (previousFile === undefined) delete process.env['ATTESTKERN_MCP_TOKENS_FILE'];
    else process.env['ATTESTKERN_MCP_TOKENS_FILE'] = previousFile;
    await endpoint.close();
  }
});

test('CIMD 客户端：登记回调匹配才继续（固定端口 + 缺省 fetch 走全局）', async () => {
  const endpoint = await TokenEndpoint.start();
  const port = await freePort();
  const clientId = 'https://client.test/meta.json';
  const originalFetch = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    ((input: string | URL, init?: RequestInit) => {
      if (String(input) === clientId) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              client_id: clientId,
              redirect_uris: [`http://127.0.0.1:${String(port)}/callback`],
              application_type: 'native',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch,
  );
  const store = new McpAuthTokenStore(tokenFile);
  try {
    const stored = await McpAuthFlow.run({
      authorizeUrl: endpoint.authorizeUrl,
      tokenUrl: endpoint.tokenUrl,
      clientId,
      resource: 'https://mcp.test/cimd',
      port,
      tokenStore: store,
      onAuthorizeUrl: (url) => {
        answerCallback(url, (state) => `code=cimd-code&state=${state}`);
      },
    }, testHost);
    assert.equal(stored.accessToken, 'flow-token');
    assert.equal(stored.resource, 'https://mcp.test/cimd');
  } finally {
    await endpoint.close();
  }
});

test('CIMD 客户端：回调未登记 → 拒绝（不发起授权）', async () => {
  const endpoint = await TokenEndpoint.start();
  const clientId = 'https://client.test/meta.json';
  const fetchImpl = (async () =>
    new Response(
      JSON.stringify({
        client_id: clientId,
        redirect_uris: ['https://client.test/other-callback'],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as unknown as typeof fetch;
  try {
    await assert.rejects(
      () =>
        McpAuthFlow.run({
          authorizeUrl: endpoint.authorizeUrl,
          tokenUrl: endpoint.tokenUrl,
          clientId,
          resource: 'https://mcp.test/cimd',
          tokenStore: new McpAuthTokenStore(tokenFile),
          fetchImpl,
          onAuthorizeUrl: () => {
            throw new Error('不应发起授权');
          },
        }, testHost),
      /CIMD 未登记回调地址/u,
    );
  } finally {
    await endpoint.close();
  }
});

test('回调 error（state 正确）→ 授权失败', async () => {
  const endpoint = await TokenEndpoint.start();
  try {
    await assert.rejects(
      () =>
        McpAuthFlow.run({
          authorizeUrl: endpoint.authorizeUrl,
          tokenUrl: endpoint.tokenUrl,
          clientId: 'plain-client',
          resource: 'https://mcp.test/error',
          tokenStore: new McpAuthTokenStore(tokenFile),
          onAuthorizeUrl: (url) => {
            answerCallback(url, (state) => `error=access_denied&state=${state}`);
          },
        }, testHost),
      /MCP auth 授权失败: access_denied/u,
    );
  } finally {
    await endpoint.close();
  }
});

test('state 不匹配的回调被忽略：不中止登录、不写攻击者错误；随后正确回调仍完成授权', async () => {
  // 2026-12-12 CR5/p25-6：回环端口对同机任意进程可达。旧实现 error 分支先于 state 校验，
  // 一条 `?error=<任意文本>` 的 GET 就能中止登录并把攻击者文本写进 CLI 错误。
  const endpoint = await TokenEndpoint.start();
  const store = new McpAuthTokenStore(tokenFile);
  try {
    const statuses: number[] = [];
    const stored = await McpAuthFlow.run({
      authorizeUrl: endpoint.authorizeUrl,
      tokenUrl: endpoint.tokenUrl,
      clientId: 'plain-client',
      resource: 'https://mcp.test/state-first',
      tokenStore: store,
      onAuthorizeUrl: (url) => {
        const { redirectUri, state } = callbackPartsOf(url);
        setTimeout(() => {
          void fetch(`${redirectUri}?error=attacker-controlled-text&state=forged`).then((response) => {
            statuses.push(response.status);
          }).catch(() => undefined);
        }, 10);
        setTimeout(() => {
          void fetch(`${redirectUri}?code=good-code&state=${state}`).catch(() => undefined);
        }, 60);
      },
    }, testHost);
    assert.equal(stored.accessToken, 'flow-token', '伪造 state 的 error 不得中止登录');
    assert.deepEqual(statuses, [400], '伪造 state 的回调只得到 400，不进流程');
  } finally {
    await endpoint.close();
  }
});

test('非本流程请求一律拒：其它路径 404 且不影响登录', async () => {
  const endpoint = await TokenEndpoint.start();
  try {
    const statuses: number[] = [];
    const stored = await McpAuthFlow.run({
      authorizeUrl: endpoint.authorizeUrl,
      tokenUrl: endpoint.tokenUrl,
      clientId: 'plain-client',
      resource: 'https://mcp.test/foreign-path',
      tokenStore: new McpAuthTokenStore(tokenFile),
      onAuthorizeUrl: (url) => {
        const { redirectUri, state } = callbackPartsOf(url);
        setTimeout(() => {
          void fetch(new URL('/favicon.ico', redirectUri)).then((response) => {
            statuses.push(response.status);
          }).catch(() => undefined);
        }, 10);
        setTimeout(() => {
          void fetch(`${redirectUri}?code=ok&state=${state}`).catch(() => undefined);
        }, 60);
      },
    }, testHost);
    assert.equal(stored.accessToken, 'flow-token');
    assert.deepEqual(statuses, [404]);
  } finally {
    await endpoint.close();
  }
});

test('缺少 state 或 code 的授权回调不能用于换取令牌', () => {
  const flow = mcpAuthorization as unknown as {
    stateMatches(state: string | undefined, expected: string): boolean;
    codeOf(callback: { code?: string }, issuer: string, strict: boolean): string;
  };
  assert.equal(flow.stateMatches(undefined, 'expected'), false);
  for (const callback of [{}, { code: '' }]) {
    assert.throws(() => flow.codeOf(callback, 'https://issuer.invalid', false), /缺少 code/u);
  }
});

test('回调缺 code → 拒绝', async () => {
  const endpoint = await TokenEndpoint.start();
  try {
    await assert.rejects(
      () =>
        McpAuthFlow.run({
          authorizeUrl: endpoint.authorizeUrl,
          tokenUrl: endpoint.tokenUrl,
          clientId: 'plain-client',
          resource: 'https://mcp.test/no-code',
          tokenStore: new McpAuthTokenStore(tokenFile),
          onAuthorizeUrl: (url) => {
            answerCallback(url, (state) => `state=${state}`);
          },
        }, testHost),
      /MCP auth 回调缺少 code/u,
    );
  } finally {
    await endpoint.close();
  }
});

test('回调 iss 与记录的 issuer 不一致 → 拒绝兑换', async () => {
  const endpoint = await TokenEndpoint.start();
  try {
    await assert.rejects(
      () =>
        McpAuthFlow.run({
          authorizeUrl: endpoint.authorizeUrl,
          tokenUrl: endpoint.tokenUrl,
          clientId: 'plain-client',
          resource: 'https://mcp.test/issuer',
          issuer: 'https://issuer.test',
          tokenStore: new McpAuthTokenStore(tokenFile),
          onAuthorizeUrl: (url) => {
            answerCallback(url, (state) => `code=c&state=${state}&iss=${encodeURIComponent('https://evil.test')}`);
          },
        }, testHost),
      /iss 与记录的 issuer 不一致/u,
    );
  } finally {
    await endpoint.close();
  }
});

test('requireIssuer 严格模式：缺 iss → 拒绝兑换', async () => {
  const endpoint = await TokenEndpoint.start();
  try {
    await assert.rejects(
      () =>
        McpAuthFlow.run({
          authorizeUrl: endpoint.authorizeUrl,
          tokenUrl: endpoint.tokenUrl,
          clientId: 'plain-client',
          resource: 'https://mcp.test/require-issuer',
          requireIssuer: true,
          tokenStore: new McpAuthTokenStore(tokenFile),
          onAuthorizeUrl: (url) => {
            answerCallback(url, (state) => `code=c&state=${state}`);
          },
        }, testHost),
      /缺少 iss/u,
    );
  } finally {
    await endpoint.close();
  }
});

test('等待回调超时 → 拒绝并关闭回环 server', async () => {
  const endpoint = await TokenEndpoint.start();
  try {
    await assert.rejects(
      () =>
        McpAuthFlow.run({
          authorizeUrl: endpoint.authorizeUrl,
          tokenUrl: endpoint.tokenUrl,
          clientId: 'plain-client',
          resource: 'https://mcp.test/timeout',
          timeoutMs: 50,
          tokenStore: new McpAuthTokenStore(tokenFile),
          onAuthorizeUrl: () => undefined,
        }, testHost),
      /等待回调超时/u,
    );
  } finally {
    await endpoint.close();
  }
});
