/**
 * 覆盖率收口（attestkern-400a / protocols）：`McpRequestStateCodec` 全分支。
 *
 * 直接构造编解码器并覆盖验签/绑定/TTL 的失败口径；伪造签名用与实现同源的
 * HMAC-SHA256 公式在测试内计算（文档化格式，不依赖私有成员）。
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, test } from 'vitest';

import { McpRequestStateCodec } from '../../../../src/protocols/mcp/mcpRequestStateCodec.ts';

const METHOD = 'tools/call';
const SECRET = 'attestkern-400a-state-secret';

const base64Url = (bytes: Buffer): string =>
  bytes.toString('base64').replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');

/** 按实现同源公式签名一段载荷（测试专用）。 */
const signOf = (body: string, secret = SECRET): string =>
  base64Url(createHmac('sha256', secret).update(body, 'ascii').digest());

/** 构造一个「签名合法、载荷可控」的 requestState。 */
const stateOf = (payload: unknown, secret = SECRET): string => {
  const body = base64Url(Buffer.from(JSON.stringify(payload), 'utf8'));
  return `${body}.${signOf(body, secret)}`;
};

const digestOf = (): string => McpRequestStateCodec.digestOf({ name: 'echo', arguments: { a: 1 } });

describe('McpRequestStateCodec：构造与摘要', () => {
  test('空 secret：fail-closed 抛错', () => {
    assert.throws(() => new McpRequestStateCodec('   '), /secret 不得为空/u);
  });

  test('digestOf：undefined / null / 标量 / 数组 / 不可序列化值都可稳定摘要', () => {
    const a = McpRequestStateCodec.digestOf(undefined);
    const b = McpRequestStateCodec.digestOf(null);
    const c = McpRequestStateCodec.digestOf('scalar');
    const d = McpRequestStateCodec.digestOf([1, 2]);
    const e = McpRequestStateCodec.digestOf(() => undefined);
    assert.match(a, /^[0-9a-f]{64}$/u);
    assert.match(b, /^[0-9a-f]{64}$/u);
    assert.match(d, /^[0-9a-f]{64}$/u);
    assert.match(e, /^[0-9a-f]{64}$/u);
    assert.notEqual(a, c);
  });
});

describe('McpRequestStateCodec：open 的失败口径', () => {
  test('往返成功：方法与摘要一致时取回 data', () => {
    const codec = new McpRequestStateCodec(SECRET);
    const state = codec.seal(METHOD, digestOf(), { step: 1 });
    const opened = codec.open(state, METHOD, digestOf());
    assert.deepEqual(opened, { ok: true, data: { step: 1 } });
  });

  test('格式非法 / 验签失败', () => {
    const codec = new McpRequestStateCodec(SECRET);
    assert.equal(codec.open('nodot', METHOD, digestOf()).ok, false);
    assert.equal(codec.open('body.', METHOD, digestOf()).ok, false);
    const other = new McpRequestStateCodec('another-secret');
    const forged = other.seal(METHOD, digestOf(), { step: 1 });
    const verdict = codec.open(forged, METHOD, digestOf());
    assert.equal(verdict.ok, false);
  });

  test('签名合法但载荷不可解析 / 形状非法', () => {
    const codec = new McpRequestStateCodec(SECRET);
    const garbageBody = base64Url(Buffer.from('not-json', 'utf8'));
    assert.equal(codec.open(`${garbageBody}.${signOf(garbageBody)}`, METHOD, digestOf()).ok, false);
    const arrayState = stateOf([1, 2, 3]);
    assert.equal(codec.open(arrayState, METHOD, digestOf()).ok, false);
    assert.equal(codec.open(stateOf(null), METHOD, digestOf()).ok, false);
    assert.equal(codec.open(stateOf(42), METHOD, digestOf()).ok, false);
  });

  test('版本 / 方法 / 摘要绑定不匹配', () => {
    const codec = new McpRequestStateCodec(SECRET);
    const digest = digestOf();
    const version = stateOf({ v: 2, exp: Date.now() + 10_000, method: METHOD, digest, data: null });
    assert.equal(codec.open(version, METHOD, digest).ok, false);
    const method = stateOf({ v: 1, exp: Date.now() + 10_000, method: 'other', digest, data: null });
    assert.equal(codec.open(method, METHOD, digest).ok, false);
    const digestMismatch = stateOf({ v: 1, exp: Date.now() + 10_000, method: METHOD, digest: 'x', data: null });
    assert.equal(codec.open(digestMismatch, METHOD, digest).ok, false);
  });

  test('有效期缺失 / 已过期', () => {
    const digest = digestOf();
    const codec = new McpRequestStateCodec(SECRET);
    const noExp = stateOf({ v: 1, method: METHOD, digest, data: null });
    assert.equal(codec.open(noExp, METHOD, digest).ok, false);
    const infiniteExp = stateOf({ v: 1, exp: 'soon', method: METHOD, digest, data: null });
    assert.equal(codec.open(infiniteExp, METHOD, digest).ok, false);

    let now = 1_000;
    const clocked = new McpRequestStateCodec(SECRET, 1_000, () => now);
    const state = clocked.seal(METHOD, digest, { step: 2 });
    now = 5_000;
    const expired = clocked.open(state, METHOD, digest);
    assert.equal(expired.ok, false);
  });
});
