/**
 * 判据：`config.mcpServers[].auth` 被真实消费（M10）。
 *
 * `McpAuthProvider.headersOf` 是「配置 → Authorization 头」的唯一落点；缺省 SDK 连接器
 * 在连接远端服务器前调用它。此前 `mcpServers.auth` 只被配置校验读取、内核无消费者。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  MCP_AUTH_UNAVAILABLE,
  McpAuthProvider,
} from '../../src/protocols/mcp/mcpAuthProvider.ts';
import type { McpServerConfig } from '../../src/contracts/ports/mcp/mcpServerConfig.ts';

const base: McpServerConfig = { name: 'demo', url: 'https://example.test/mcp' };

test('无认证配置不读取令牌，普通 bearer 不能复用 OAuth 凭据', async () => {
  const provider = new McpAuthProvider() as unknown as {
    tokenOf(server: McpServerConfig, env: object, now: number, request: typeof fetch): Promise<string | undefined>;
    storedOauthToken(server: McpServerConfig, auth: NonNullable<McpServerConfig['auth']>, env: object,
      now: number, request: typeof fetch): Promise<string | undefined>;
  };
  const offline = async (): Promise<Response> => assert.fail('不得发起网络请求');
  assert.equal(await provider.tokenOf(base, {}, 0, offline), undefined);
  assert.equal(await provider.tokenOf({ ...base, auth: { type: 'none' } }, {}, 0, offline), undefined);
  assert.equal(await provider.storedOauthToken(base, { type: 'bearer' }, {}, 0, offline), undefined);
});

test('m10-mcp-auth-bearer：auth.token 变成 Authorization，且覆盖静态旧头', async () => {
  const headers = await new McpAuthProvider().headersOf(
    {
      ...base,
      headers: { 'X-Trace': '1', Authorization: 'Bearer stale' },
      auth: { type: 'bearer', token: 'fresh-token' },
    },
    {},
  );
  assert.equal(headers['Authorization'], 'Bearer fresh-token');
  assert.equal(headers['X-Trace'], '1', '静态头必须保留');
  assert.equal(
    Object.keys(headers).some((key) => key !== 'Authorization' && key.toLowerCase() === 'authorization'),
    false,
  );
});

test('m10-mcp-auth-env：tokenEnv 从环境变量取令牌；缺失时 fail-closed', async () => {
  const headers = await new McpAuthProvider().headersOf(
    { ...base, auth: { type: 'bearer', tokenEnv: 'DEMO_MCP_TOKEN' } },
    { DEMO_MCP_TOKEN: 'from-env' },
  );
  assert.equal(headers['Authorization'], 'Bearer from-env');
  await assert.rejects(
    () =>
      new McpAuthProvider().headersOf(
        { ...base, auth: { type: 'bearer', tokenEnv: 'MISSING_TOKEN' } },
        {},
      ),
    (error: unknown) =>
      (error as Error).message.startsWith(MCP_AUTH_UNAVAILABLE),
    '缺少令牌必须 fail-closed（绝不发匿名请求）',
  );
});

test('m10-mcp-auth-oauth：已有 accessToken 可直接消费', async () => {
  const headers = await new McpAuthProvider().headersOf(
    {
      ...base,
      auth: {
        type: 'oauth',
        accessToken: 'oauth-token',
        resource: 'https://example.test/mcp',
      },
    },
    {},
  );
  assert.equal(headers['Authorization'], 'Bearer oauth-token');
});
