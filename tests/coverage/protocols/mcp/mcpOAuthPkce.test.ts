/**
 * 覆盖率补测：`McpOAuthPkce`（verifier/challenge/state/授权 URL/回调解析）。
 *
 * 断言口径：RFC 7636 已知向量；state 高熵；授权 URL 端点必须是 https（回环 http 例外）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpOAuthPkce } from '../../../../src/protocols/mcp/mcpOAuthPkce.ts';

/** RFC 7636 附录 B 的 verifier 与 challenge 向量。 */
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

test('create：缺省随机 verifier 合法，challenge 与 S256 计算一致', () => {
  const pair = McpOAuthPkce.create();
  assert.equal(pair.method, 'S256');
  assert.equal(McpOAuthPkce.isVerifier(pair.verifier), true);
  assert.equal(pair.challenge, McpOAuthPkce.challengeOf(pair.verifier));
});

test('create：注入字节 → 确定性 verifier（base64url），challenge 走 S256', () => {
  const pair = McpOAuthPkce.create(Buffer.from('state-bytes'));
  assert.equal(pair.verifier, 'c3RhdGUtYnl0ZXM');
  assert.equal(pair.challenge, McpOAuthPkce.challengeOf('c3RhdGUtYnl0ZXM'));
  assert.equal(pair.method, 'S256');
});

test('challengeOf：RFC 7636 附录 B 的 S256 向量', () => {
  assert.equal(McpOAuthPkce.challengeOf(VERIFIER), CHALLENGE);
});

test('state：注入字节确定性输出，缺省为 43 字符 base64url', () => {
  assert.equal(McpOAuthPkce.state(Buffer.from('state-bytes')), 'c3RhdGUtYnl0ZXM');
  const state = McpOAuthPkce.state();
  assert.match(state, /^[A-Za-z0-9\-._~]{43}$/u);
});

test('authorizationUrl：固定参数 + scope + resource', () => {
  const url = new URL(
    McpOAuthPkce.authorizationUrl({
      authorizationEndpoint: 'https://auth.test/authorize',
      clientId: 'client-1',
      redirectUri: 'http://127.0.0.1:9999/callback',
      challenge: 'chal',
      state: 'st',
      scopes: ['read', 'write'],
      resource: 'https://mcp.test',
    }),
  );
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), 'client-1');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:9999/callback');
  assert.equal(url.searchParams.get('code_challenge'), 'chal');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('state'), 'st');
  assert.equal(url.searchParams.get('scope'), 'read write');
  assert.equal(url.searchParams.get('resource'), 'https://mcp.test');
});

test('authorizationUrl：空 scope 与缺省 resource 不写入查询串', () => {
  const url = new URL(
    McpOAuthPkce.authorizationUrl({
      authorizationEndpoint: 'https://auth.test/authorize',
      clientId: 'client-1',
      redirectUri: 'http://127.0.0.1:1/callback',
      challenge: 'chal',
      state: 'st',
      scopes: [],
    }),
  );
  assert.equal(url.searchParams.has('scope'), false);
  assert.equal(url.searchParams.has('resource'), false);
});

test('authorizationUrl：非回环 http 与非法 URL 拒绝', () => {
  const build = (endpoint: string): string =>
    McpOAuthPkce.authorizationUrl({
      authorizationEndpoint: endpoint,
      clientId: 'c',
      redirectUri: 'http://127.0.0.1/cb',
      challenge: 'x',
      state: 's',
    });
  assert.throws(() => build('http://auth.test/authorize'), /必须使用 https/);
  assert.throws(() => build('not a url'), /不是合法 URL/);
  assert.equal(
    new URL(build('http://127.0.0.1:8080/authorize')).hostname,
    '127.0.0.1',
  );
});

test('parseCallback：code/state/error/error_description/iss 全解析', () => {
  const callback = McpOAuthPkce.parseCallback(
    'http://127.0.0.1:1/callback?code=abc&state=st&error=access_denied&error_description=nope&iss=https%3A%2F%2Fauth.test',
  );
  assert.deepEqual(callback, {
    code: 'abc',
    state: 'st',
    error: 'access_denied',
    errorDescription: 'nope',
    iss: 'https://auth.test',
  });
});

test('parseCallback：无查询参数返回空对象', () => {
  assert.deepEqual(McpOAuthPkce.parseCallback('http://127.0.0.1:1/callback'), {});
});

test('isVerifier：长度与字符集边界', () => {
  assert.equal(McpOAuthPkce.isVerifier(VERIFIER), true);
  assert.equal(McpOAuthPkce.isVerifier('short'), false);
  assert.equal(McpOAuthPkce.isVerifier(`${'a'.repeat(42)}!`), false);
  assert.equal(McpOAuthPkce.isVerifier('a'.repeat(129)), false);
});
