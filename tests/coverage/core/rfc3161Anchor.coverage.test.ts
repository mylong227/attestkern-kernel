/**
 * 覆盖率补测（域 D / receipts）：`Rfc3161Anchor`。
 *
 * 覆盖目标：未配置 TSA 的诚实空锚、最小 TimeStampReq 的 DER 长短长度头、请求/响应
 * 哈希与 nonce 双重形态守卫、HTTP 错误、content-length 与实体超限、fetch 异常兜底。
 *
 * 说明：nonce 是 `randomBytes(8)`，测试从请求体末段（certReq 之前的 INTEGER）解出，
 * 不伪造「包含即可」的弱判据。
 */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'vitest';

import { Rfc3161Anchor } from '../../../src/kernel/receipts/anchors/rfc3161Anchor.ts';
import { Rfc3161TokenParser } from '../../../src/kernel/receipts/anchors/rfc3161TokenParser.ts';

/** 一次假 TSA 响应。 */
interface FakeResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: Headers;
  readonly body: Buffer;
}

/** 把假响应包成 fetch 的 Response 形状。 */
const responseOf = (fake: FakeResponse): Response =>
  ({
    ok: fake.ok,
    status: fake.status,
    headers: fake.headers,
    arrayBuffer: async (): Promise<ArrayBuffer> => {
      const buffer = new ArrayBuffer(fake.body.length);
      new Uint8Array(buffer).set(fake.body);
      return buffer;
    },
  }) as unknown as Response;

/** 从请求体解出 nonce 字节（结构：SEQUENCE { version, imprint, INTEGER nonce, BOOLEAN }）。 */
const nonceOf = (request: Uint8Array): Buffer => {
  const body = Buffer.from(request);
  return body.subarray(body.length - 3 - 8, body.length - 3);
};

/** 构造一个成功/失败的假 TSA（记录收到的请求）。 */
class FakeTsa {
  public lastInit: RequestInit | undefined;
  public lastUrl: string | undefined;
  public respond: (request: Uint8Array) => FakeResponse;
  public throwError: unknown;

  public constructor(respond: (request: Uint8Array) => FakeResponse) {
    this.respond = respond;
  }

  public fetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    this.lastUrl = String(url);
    this.lastInit = init;
    if (this.throwError !== undefined) throw this.throwError;
    const body = init?.body;
    const request = body instanceof Uint8Array ? body : new Uint8Array();
    return responseOf(this.respond(request));
  }) as unknown as typeof fetch;
}

/** 一个 hash 形状合规的载荷哈希（32 字节 hex）。 */
const PAYLOAD_HASH = 'ab'.repeat(32);

test('未配置/空白 TSA 端点：如实返回空锚，不发请求', async () => {
  let called = false;
  const fetchImpl = (async (): Promise<Response> => {
    called = true;
    return responseOf({ ok: true, status: 200, headers: new Headers(), body: Buffer.alloc(0) });
  }) as unknown as typeof fetch;
  assert.deepEqual(await new Rfc3161Anchor({ fetchImpl }).anchor(PAYLOAD_HASH), []);
  assert.deepEqual(await new Rfc3161Anchor({ tsaUrl: '   ', fetchImpl }).anchor(PAYLOAD_HASH), []);
  assert.equal(called, false);
});

test('成功取锚：请求头/方法正确，令牌回显请求哈希与本次 nonce', async () => {
  const tsa = new FakeTsa((request) => {
    const nonce = nonceOf(request);
    const token = Buffer.concat([Buffer.from(PAYLOAD_HASH, 'hex'), nonce, Buffer.from('trailer')]);
    return { ok: true, status: 200, headers: new Headers(), body: token };
  });
  const anchor = new Rfc3161Anchor({ tsaUrl: 'https://tsa.test', fetchImpl: tsa.fetch, timeoutMs: 1_234 });
  const anchors = await anchor.anchor(PAYLOAD_HASH);

  assert.equal(anchors.length, 1);
  const first = anchors[0];
  assert.equal(first?.kind, 'rfc3161');
  assert.equal(typeof first?.anchoredAt, 'string');
  const nonce = nonceOf(tsa.lastInit?.body as Uint8Array);
  assert.equal(first?.nonce, nonce.toString('hex'));
  assert.deepEqual(Buffer.from(first?.token ?? '', 'base64'), Buffer.concat([
    Buffer.from(PAYLOAD_HASH, 'hex'),
    nonce,
    Buffer.from('trailer'),
  ]));
  assert.equal(tsa.lastUrl, 'https://tsa.test');
  assert.equal(tsa.lastInit?.method, 'POST');
  assert.equal(
    (tsa.lastInit?.headers as Record<string, string>)['content-type'],
    'application/timestamp-query',
  );
  assert.ok(tsa.lastInit?.signal instanceof AbortSignal);
});

test('HTTP 非 2xx ⇒ 空锚', async () => {
  const tsa = new FakeTsa(() => ({ ok: false, status: 503, headers: new Headers(), body: Buffer.alloc(0) }));
  assert.deepEqual(
    await new Rfc3161Anchor({ tsaUrl: 'https://tsa.test', fetchImpl: tsa.fetch }).anchor(PAYLOAD_HASH),
    [],
  );
});

test('content-length 超过令牌上限 ⇒ 不读实体，空锚', async () => {
  const tsa = new FakeTsa(() => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-length': String(Rfc3161TokenParser.MAX_TOKEN_BYTES + 1) }),
    body: Buffer.alloc(0),
  }));
  assert.deepEqual(
    await new Rfc3161Anchor({ tsaUrl: 'https://tsa.test', fetchImpl: tsa.fetch }).anchor(PAYLOAD_HASH),
    [],
  );
});

test('实体超过令牌上限（content-length 缺失）⇒ 空锚', async () => {
  const tsa = new FakeTsa(() => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: Buffer.alloc(Rfc3161TokenParser.MAX_TOKEN_BYTES + 1, 0),
  }));
  assert.deepEqual(
    await new Rfc3161Anchor({ tsaUrl: 'https://tsa.test', fetchImpl: tsa.fetch }).anchor(PAYLOAD_HASH),
    [],
  );
});

test('形态守卫：令牌不含载荷哈希 / 不含本次 nonce ⇒ 空锚', async () => {
  const hashMismatch = new FakeTsa(() => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: Buffer.from('no hash here'),
  }));
  assert.deepEqual(
    await new Rfc3161Anchor({ tsaUrl: 'https://tsa.test', fetchImpl: hashMismatch.fetch }).anchor(PAYLOAD_HASH),
    [],
  );

  const nonceMismatch = new FakeTsa(() => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    // 只含哈希、不含本次请求的 random nonce。
    body: Buffer.from(PAYLOAD_HASH, 'hex'),
  }));
  assert.deepEqual(
    await new Rfc3161Anchor({ tsaUrl: 'https://tsa.test', fetchImpl: nonceMismatch.fetch }).anchor(PAYLOAD_HASH),
    [],
  );
});

test('fetch 抛错（无网/超时）⇒ 空锚，不向审计链写入', async () => {
  const tsa = new FakeTsa(() => ({ ok: true, status: 200, headers: new Headers(), body: Buffer.alloc(0) }));
  tsa.throwError = new Error('network down');
  assert.deepEqual(
    await new Rfc3161Anchor({ tsaUrl: 'https://tsa.test', fetchImpl: tsa.fetch }).anchor(PAYLOAD_HASH),
    [],
  );
});

test('DER 长长度头：超过 127 字节的 imprint 走 0x80|len 编码，请求结构自洽', () => {
  const longHash = 'cd'.repeat(300);
  const built = Rfc3161Anchor.timeStampRequestWithNonce(longHash);
  assert.equal(built.nonceBytes.length, 8);
  assert.equal(built.nonce, built.nonceBytes.toString('hex'));
  // 请求体以 SEQUENCE 长长度头开头（0x30 0x82 ...），且末尾是 certReq（01 01 ff）。
  assert.equal(built.request[0], 0x30);
  assert.equal(built.request[1], 0x82);
  assert.deepEqual(built.request.subarray(built.request.length - 3), Buffer.from([0x01, 0x01, 0xff]));
  // 静态 timeStampRequest 与带 nonce 版本同构（nonce 每次随机，只比长度与头部）。
  const plain = Rfc3161Anchor.timeStampRequest(longHash);
  assert.equal(plain.length, built.request.length);
  assert.equal(plain[0], 0x30);
  assert.equal(plain[1], 0x82);
});
