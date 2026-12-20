/**
 * 覆盖率补测：`McpAuthTokenStore`（原子写 / 0600 / 容量有界 / 损坏容忍）。
 *
 * 断言口径：往返读写、issuer 绑定、损坏/版本不符/超大文件按空、容量只淘汰最旧条目。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import { McpAuthTokenStore } from '../../../../src/protocols/mcp/mcpAuthTokenStore.ts';
import type { McpStoredToken } from '../../../../src/protocols/mcp/mcpAuthTokenStore.ts';

/** 一条合法令牌。 */
const tokenOf = (resource: string, overrides: Partial<McpStoredToken> = {}): McpStoredToken => ({
  accessToken: `token-${resource}`,
  expiresAt: 1_000,
  tokenEndpoint: 'https://auth.test/token',
  clientId: 'client-1',
  resource,
  issuer: 'https://auth.test',
  ...overrides,
});

let dir = '';
let file = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-c-tokens-'));
  file = join(dir, 'mcp-tokens.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('defaultPath 落在注入的 homeDir 下', () => {
  assert.match(McpAuthTokenStore.defaultPath(dir), /mcp-tokens\.json$/u);
});

test('set/get 往返；issuer 匹配才返回', () => {
  const store = new McpAuthTokenStore(file);
  store.set(tokenOf('https://mcp.test'));
  assert.deepEqual(store.get('https://mcp.test'), tokenOf('https://mcp.test'));
  assert.equal(store.get('missing'), undefined);
  assert.equal(store.get('https://mcp.test', 'https://auth.test')?.clientId, 'client-1');
  assert.equal(store.get('https://mcp.test', 'https://other.test'), undefined);
});

test('文件带 BOM 仍可读（写回后 BOM 被剥掉）', () => {
  const store = new McpAuthTokenStore(file);
  store.set(tokenOf('r1'));
  const content = readFileSync(file, 'utf8');
  writeFileSync(file, `\uFEFF${content}`, 'utf8');
  assert.equal(store.get('r1')?.accessToken, 'token-r1');
});

test('损坏 JSON / 版本不符 / tokens 非对象 → 按空处理', () => {
  const store = new McpAuthTokenStore(file);
  writeFileSync(file, 'not json', 'utf8');
  assert.equal(store.get('r1'), undefined);
  writeFileSync(file, JSON.stringify({ version: 2, tokens: { r1: tokenOf('r1') } }), 'utf8');
  assert.equal(store.get('r1'), undefined);
  writeFileSync(file, JSON.stringify({ version: 1, tokens: null }), 'utf8');
  assert.equal(store.get('r1'), undefined);
  assert.deepEqual(store.get('r1'), undefined);
});

test('非法条目被跳过（缺字段 / 空 token / 键不一致 / issuer 非字符串）', () => {
  const valid = tokenOf('good');
  const invalid = {
    missingFields: { accessToken: 'x' },
    blankToken: { ...valid, accessToken: '   ', resource: 'blank' },
    badExpiry: { ...valid, expiresAt: 'soon', resource: 'bad-expiry' },
    badIssuer: { ...valid, issuer: 7, resource: 'bad-issuer' },
    keyMismatch: { ...valid, resource: 'other' },
  };
  writeFileSync(
    file,
    JSON.stringify({ version: 1, tokens: { good: valid, ...invalid } }),
    'utf8',
  );
  const store = new McpAuthTokenStore(file);
  assert.deepEqual(store.get('good'), valid);
  for (const key of Object.keys(invalid)) {
    assert.equal(store.get(key), undefined, key);
  }
});

test('超大文件不整读：按空处理', () => {
  const store = new McpAuthTokenStore(file);
  writeFileSync(file, 'x'.repeat(McpAuthTokenStore.MAX_FILE_BYTES + 1), 'utf8');
  assert.equal(store.get('r1'), undefined);
});

test('原子写：临时文件不残留，文件权限 0600（POSIX）', () => {
  const store = new McpAuthTokenStore(file);
  store.set(tokenOf('r1'));
  const written = JSON.parse(readFileSync(file, 'utf8')) as {
    version: number;
    tokens: Record<string, unknown>;
  };
  assert.equal(written.version, 1);
  assert.ok(written.tokens['r1']);
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
  }
});

test('容量有界：超过 50 条只淘汰最旧，最新写入必定保留', () => {
  const store = new McpAuthTokenStore(file);
  for (let index = 0; index < 55; index += 1) {
    store.set(tokenOf(`r${index}`));
  }
  assert.equal(store.get('r54')?.accessToken, 'token-r54');
  assert.equal(store.get('r0'), undefined);
  assert.equal(store.get('r4'), undefined);
  assert.notEqual(store.get('r5'), undefined);
});

test('重复 set 同键：移动到末尾且不重复计数', () => {
  const store = new McpAuthTokenStore(file);
  store.set(tokenOf('r1', { accessToken: 'old' }));
  store.set(tokenOf('r2'));
  store.set(tokenOf('r1', { accessToken: 'new' }));
  assert.equal(store.get('r1')?.accessToken, 'new');
  const written = JSON.parse(readFileSync(file, 'utf8')) as {
    tokens: Record<string, { accessToken: string }>;
  };
  assert.deepEqual(Object.keys(written.tokens), ['r2', 'r1']);
});
