/**
 * 覆盖率补测（wave2 / protocols-derive）：MCP HTTP 纯函数、请求体读取、`_meta` 解析与订阅服务。
 *
 * 全部本机替身：`PassThrough` 模拟请求流、内存 channel 模拟 SSE 流；不监听端口、不出网。
 */
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, test } from 'vitest';

import type { RpcMessage } from '../../../../src/contracts/server/jsonRpc.ts';
import type { SubscriptionChannel } from '../../../../src/contracts/ports/server/subscriptionChannel.ts';
import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import { McpHttp } from '../../../../src/protocols/mcp/mcpHttpSupport/mcpHttp.ts';
import { McpHttpBodyReader } from '../../../../src/protocols/mcp/mcpHttpBodyReader.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpRequestContext } from '../../../../src/protocols/mcp/mcpRequestContext.ts';
import { McpSubscriptionService } from '../../../../src/protocols/mcp/mcpSubscriptionService.ts';

/** 伪造 node:http 请求（只带 header 与流语义）。 */
class FakeRequest extends PassThrough {
  public readonly headers: Record<string, string | string[] | undefined>;
  public resumeCalls = 0;

  public constructor(headers: Record<string, string | string[] | undefined> = {}) {
    super();
    this.headers = headers;
  }

  public override resume(): this {
    this.resumeCalls += 1;
    super.resume();
    return this;
  }
}

/** 伪造 node:http 响应（只记录写入）。 */
class FakeResponse {
  public readonly headers: Record<string, string | number> = {};

  public setHeader(name: string, value: string | number): void {
    this.headers[name.toLowerCase()] = value;
  }
}

describe('McpHttp 配置归一化与头解析', () => {
  test('normalizeHttpConfig：默认值与非法值 fail-fast', () => {
    const config = McpHttp.normalizeHttpConfig({ host: '127.0.0.1', port: 0 });
    assert.deepEqual(config, {
      host: '127.0.0.1',
      port: 0,
      path: '/mcp',
      bodyLimitBytes: 1024 * 1024,
      readTimeoutMs: 10_000,
      corsOrigin: McpHttp.CORS_ORIGIN_LOOPBACK_ECHO,
      token: '',
    });
    const normalized = McpHttp.normalizeHttpConfig({
      host: '127.0.0.1',
      port: 1,
      path: '/custom///',
      bodyLimitBytes: 8,
      readTimeoutMs: 9,
      corsOrigin: 'http://localhost:5173',
      token: '  tok  ',
    });
    assert.equal(normalized.path, '/custom');
    assert.equal(normalized.token, 'tok');
    assert.equal(McpHttp.normalizeHttpConfig({ host: '127.0.0.1', port: 1, path: '/' }).path, '/');
    const invalid: ReadonlyArray<{ readonly config: Parameters<typeof McpHttp.normalizeHttpConfig>[0]; readonly pattern: RegExp }> = [
      { config: { host: '  ', port: 0 }, pattern: /非空 host/u },
      { config: { host: '127.0.0.1', port: -1 }, pattern: /端口/u },
      { config: { host: '127.0.0.1', port: 65_536 }, pattern: /端口/u },
      { config: { host: '127.0.0.1', port: 1.5 }, pattern: /端口/u },
      { config: { host: '127.0.0.1', port: 0, path: 'mcp' }, pattern: /路径/u },
      { config: { host: '127.0.0.1', port: 0, bodyLimitBytes: 0 }, pattern: /bodyLimitBytes/u },
      { config: { host: '127.0.0.1', port: 0, readTimeoutMs: 0 }, pattern: /readTimeoutMs/u },
      { config: { host: '127.0.0.1', port: 0, corsOrigin: '  ' }, pattern: /corsOrigin/u },
    ];
    for (const entry of invalid) {
      assert.throws(() => McpHttp.normalizeHttpConfig(entry.config), entry.pattern);
    }
  });

  test('headerText / 路径 / Content-Type / Accept', () => {
    assert.equal(McpHttp.headerText(new FakeRequest({ 'x-a': 'v' }), 'x-a'), 'v');
    assert.equal(McpHttp.headerText(new FakeRequest({ 'x-a': ['first', 'second'] }), 'x-a'), 'first');
    assert.equal(McpHttp.headerText(new FakeRequest({ 'x-a': '   ' }), 'x-a'), undefined);
    assert.equal(McpHttp.headerText(new FakeRequest({}), 'missing'), undefined);
    assert.equal(McpHttp.matchesHttpPath('/', '/'), true);
    assert.equal(McpHttp.matchesHttpPath('/mcp', '/mcp'), true);
    assert.equal(McpHttp.matchesHttpPath('/mcp/', '/mcp'), true);
    assert.equal(McpHttp.matchesHttpPath('/mcp/extra', '/mcp'), false);
    assert.equal(McpHttp.matchesHttpPath('/other', '/mcp'), false);
    assert.equal(McpHttp.isJsonContentType('application/json; charset=utf-8'), true);
    assert.equal(McpHttp.isJsonContentType(' APPLICATION/JSON '), true);
    assert.equal(McpHttp.isJsonContentType('text/plain'), false);
    assert.equal(McpHttp.isJsonContentType(undefined), false);
    assert.equal(McpHttp.acceptsMediaType(undefined, 'application/json'), true);
    assert.equal(McpHttp.acceptsMediaType('*/*', 'text/event-stream'), true);
    assert.equal(McpHttp.acceptsMediaType('application/*', 'application/json'), true);
    assert.equal(McpHttp.acceptsMediaType('application/*', 'text/event-stream'), false);
    assert.equal(McpHttp.acceptsMediaType('text/plain, text/event-stream;q=1', 'text/event-stream'), true);
    assert.equal(McpHttp.acceptsMediaType('text/plain', 'application/json'), false);
  });

  test('metaVersionOf / normalizeHttpMessages', () => {
    assert.equal(McpHttp.metaVersionOf({ jsonrpc: '2.0', id: 1, result: {} } as RpcMessage), undefined);
    assert.equal(McpHttp.metaVersionOf({ jsonrpc: '2.0', id: 1, method: 'x', params: {} } as RpcMessage), undefined);
    assert.equal(McpHttp.metaVersionOf({ jsonrpc: '2.0', id: 1, method: 'x', params: { _meta: 5 } } as RpcMessage), undefined);
    assert.equal(
      McpHttp.metaVersionOf({
        jsonrpc: '2.0',
        id: 1,
        method: 'x',
        params: { _meta: { [McpProtocol.META_PROTOCOL_VERSION]: '' } },
      } as RpcMessage),
      undefined,
    );
    assert.equal(
      McpHttp.metaVersionOf({
        jsonrpc: '2.0',
        id: 1,
        method: 'x',
        params: { _meta: { [McpProtocol.META_PROTOCOL_VERSION]: '2026-07-28' } },
      } as RpcMessage),
      '2026-07-28',
    );
    assert.equal(McpHttp.normalizeHttpMessages({}), undefined);
    assert.equal(McpHttp.normalizeHttpMessages('x'), undefined);
    assert.equal(McpHttp.normalizeHttpMessages([]), undefined);
    assert.equal(McpHttp.normalizeHttpMessages([{}]), undefined);
    assert.equal(McpHttp.normalizeHttpMessages({ jsonrpc: '1.0', method: 'x' }), undefined);
    assert.equal(McpHttp.normalizeHttpMessages({ jsonrpc: '2.0', method: '' }), undefined);
    assert.equal(McpHttp.normalizeHttpMessages({ jsonrpc: '2.0', method: 'x', params: [] }), undefined);
    assert.equal(McpHttp.normalizeHttpMessages({ jsonrpc: '2.0', method: 'x', id: true }), undefined);
    assert.deepEqual(McpHttp.normalizeHttpMessages({ jsonrpc: '2.0', method: 'x' }), [{ jsonrpc: '2.0', method: 'x' }]);
    assert.deepEqual(McpHttp.normalizeHttpMessages({ jsonrpc: '2.0', method: 'x', id: 'a', params: { a: 1 } }), [
      { jsonrpc: '2.0', method: 'x', id: 'a', params: { a: 1 } },
    ]);
    assert.deepEqual(McpHttp.normalizeHttpMessages({ jsonrpc: '2.0', method: 'x', id: 2 }), [
      { jsonrpc: '2.0', method: 'x', id: 2 },
    ]);
    assert.deepEqual(McpHttp.normalizeHttpMessages({ jsonrpc: '2.0', method: 'x', params: null }), [
      { jsonrpc: '2.0', method: 'x' },
    ]);
    assert.equal(McpHttp.normalizeHttpMessages([{ jsonrpc: '2.0', method: 'x' }, { bad: true }]), undefined);
  });

  test('headerMismatchOf：版本 / Mcp-Method / Mcp-Name 一致性', () => {
    const modernMessage = (method: string, params: Record<string, unknown> = {}): RpcMessage =>
      ({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
            [McpProtocol.META_CLIENT_CAPABILITIES]: {},
          },
        },
      }) as RpcMessage;
    const mismatch = (
      headers: Record<string, string>,
      messages: readonly RpcMessage[],
      batch = false,
    ): number | undefined => {
      const request = new FakeRequest(headers);
      return McpHttp.headerMismatchOf(request, messages, batch)?.code;
    };
    assert.equal(mismatch({}, [modernMessage('tools/list')]), McpProtocol.ERROR_HEADER_MISMATCH);
    for (const method of ['tasks/get', 'tasks/update', 'tasks/cancel']) {
      const headers = { 'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2, 'mcp-method': method, 'mcp-name': 'task-1' };
      assert.equal(mismatch(headers, [modernMessage(method, { taskId: 'task-1' })]), undefined);
      assert.equal(mismatch(headers, [modernMessage(method, { taskId: 'task-2' })]), McpProtocol.ERROR_HEADER_MISMATCH);
    }
    assert.equal(
      mismatch({ 'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION }, [modernMessage('tools/list')]),
      McpProtocol.ERROR_HEADER_MISMATCH,
    );
    assert.equal(
      mismatch(
        { 'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2 },
        [modernMessage('tools/list')],
      ),
      McpProtocol.ERROR_HEADER_MISMATCH,
    );
    assert.equal(
      mismatch(
        { 'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2, 'mcp-method': 'tools/list' },
        [modernMessage('tools/list')],
      ),
      undefined,
    );
    assert.equal(
      mismatch(
        {
          'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
          'mcp-method': 'tools/call',
          'mcp-name': 'echo',
        },
        [modernMessage('tools/call', { name: 'echo' })],
      ),
      undefined,
    );
    assert.equal(
      mismatch(
        {
          'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
          'mcp-method': 'tools/call',
        },
        [modernMessage('tools/call', { name: 'echo' })],
      ),
      McpProtocol.ERROR_HEADER_MISMATCH,
    );
    assert.equal(
      mismatch(
        {
          'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
          'mcp-method': 'tools/call',
          'mcp-name': 'other',
        },
        [modernMessage('tools/call', { name: 'echo' })],
      ),
      McpProtocol.ERROR_HEADER_MISMATCH,
    );
    assert.equal(
      mismatch(
        {
          'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
          'mcp-method': 'tools/list',
          'mcp-name': 'echo',
        },
        [modernMessage('tools/list')],
      ),
      McpProtocol.ERROR_HEADER_MISMATCH,
    );
    assert.equal(
      mismatch({ 'mcp-protocol-version': '1999-01-01' }, [
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } as RpcMessage,
      ]),
      McpProtocol.ERROR_UNSUPPORTED_PROTOCOL_VERSION,
    );
    assert.equal(
      mismatch({}, [
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } as RpcMessage,
      ]),
      undefined,
    );
    assert.equal(
      mismatch(
        { 'mcp-method': 'tools/list' },
        [
          { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } as RpcMessage,
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo' } } as RpcMessage,
        ],
        true,
      ),
      McpProtocol.ERROR_HEADER_MISMATCH,
    );
  });

  test('statusOfRpcMessage / CORS / listenFailureOf / listenAddressOf / isListenRequest', () => {
    assert.equal(McpHttp.statusOfRpcMessage({ jsonrpc: '2.0', method: 'x', params: {} } as RpcMessage), 200);
    assert.equal(McpHttp.statusOfRpcMessage({ jsonrpc: '2.0', id: 1, result: {} } as RpcMessage), 200);
    assert.equal(
      McpHttp.statusOfRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        error: { code: McpProtocol.ERROR_HEADER_MISMATCH, message: 'x' },
      } as RpcMessage),
      400,
    );
    assert.equal(
      McpHttp.statusOfRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        error: { code: McpProtocol.ERROR_UNSUPPORTED_PROTOCOL_VERSION, message: 'x' },
      } as RpcMessage),
      400,
    );
    assert.equal(
      McpHttp.statusOfRpcMessage({
        jsonrpc: '2.0', id: 1, error: { code: McpProtocol.ERROR_INVALID_PARAMS, message: 'x' },
      } as RpcMessage),
      400,
    );
    assert.equal(
      McpHttp.statusOfRpcMessage({
        jsonrpc: '2.0', id: 1,
        error: { code: McpProtocol.ERROR_MISSING_CLIENT_CAPABILITY, message: 'x' },
      } as RpcMessage),
      400,
    );
    assert.equal(
      McpHttp.statusOfRpcMessage({
        jsonrpc: '2.0', id: 1, error: { code: McpProtocol.ERROR_METHOD_NOT_FOUND, message: 'x' },
      } as RpcMessage),
      404,
    );
    assert.equal(
      McpHttp.statusOfRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        error: { code: McpProtocol.ERROR_INTERNAL, message: 'x' },
      } as RpcMessage),
      200,
    );
    const response = new FakeResponse();
    McpHttp.applyCorsHeaders(response, '*', undefined);
    assert.equal(response.headers['access-control-allow-origin'], '*');
    const loopback = new FakeResponse();
    McpHttp.applyCorsHeaders(loopback, McpHttp.CORS_ORIGIN_LOOPBACK_ECHO, 'http://localhost:5173');
    assert.equal(loopback.headers['access-control-allow-origin'], 'http://localhost:5173');
    const external = new FakeResponse();
    McpHttp.applyCorsHeaders(external, McpHttp.CORS_ORIGIN_LOOPBACK_ECHO, 'http://evil.example');
    assert.equal(external.headers['access-control-allow-origin'], undefined);
    assert.equal(external.headers['vary'], 'Origin');
    const exact = new FakeResponse();
    McpHttp.applyCorsHeaders(exact, 'http://localhost:5173', 'http://localhost:5173');
    assert.equal(exact.headers['access-control-allow-origin'], 'http://localhost:5173');
    const exactMismatch = new FakeResponse();
    McpHttp.applyCorsHeaders(exactMismatch, 'http://localhost:5173', 'http://other');
    assert.equal(exactMismatch.headers['access-control-allow-origin'], undefined);
    const invalidOrigin = new FakeResponse();
    McpHttp.applyCorsHeaders(invalidOrigin, McpHttp.CORS_ORIGIN_LOOPBACK_ECHO, 'not a url');
    assert.equal(invalidOrigin.headers['access-control-allow-origin'], undefined);
    const config = McpHttp.normalizeHttpConfig({ host: '127.0.0.1', port: 8080 });
    assert.match(McpHttp.listenFailureOf(config, Object.assign(new Error('in use'), { code: 'EADDRINUSE' })).message, /已被占用/u);
    assert.match(McpHttp.listenFailureOf(config, Object.assign(new Error('denied'), { code: 'EACCES' })).message, /权限不足/u);
    assert.match(McpHttp.listenFailureOf(config, Object.assign(new Error('bad host'), { code: 'EADDRNOTAVAIL' })).message, /主机地址不可用/u);
    assert.match(McpHttp.listenFailureOf(config, Object.assign(new Error('dns'), { code: 'ENOTFOUND' })).message, /主机地址不可用/u);
    assert.match(McpHttp.listenFailureOf(config, 'raw-failure').message, /raw-failure/u);
    assert.throws(() => McpHttp.listenAddressOf({ address: () => null }, '127.0.0.1'), /未监听/u);
    assert.throws(() => McpHttp.listenAddressOf({ address: () => 'pipe' }, '127.0.0.1'), /未监听/u);
    assert.deepEqual(
      McpHttp.listenAddressOf({ address: () => ({ port: 1234, family: 'IPv4', address: '127.0.0.1' }) }, '127.0.0.1'),
      { host: '127.0.0.1', port: 1234 },
    );
    assert.equal(
      McpHttp.isListenRequest({
        jsonrpc: '2.0',
        id: 1,
        method: McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN,
        params: {},
      } as RpcMessage),
      true,
    );
    assert.equal(McpHttp.isListenRequest({ jsonrpc: '2.0', method: McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN } as RpcMessage), false);
    assert.equal(McpHttp.isListenRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } as RpcMessage), false);
  });
});

describe('McpHttpBodyReader', () => {
  class ReaderFixture {
    public readonly errors: { readonly status: number; readonly code: number; readonly message: string }[] = [];
    public readonly config = McpHttp.normalizeHttpConfig({ host: '127.0.0.1', port: 0, bodyLimitBytes: 512, readTimeoutMs: 30 });
    public readonly reader: McpHttpBodyReader<FakeResponse>;

    public constructor() {
      this.reader = new McpHttpBodyReader<FakeResponse>(this.config, (_response, status, code, message) => {
        this.errors.push({ status, code, message });
      });
    }

    public response(): FakeResponse {
      return new FakeResponse();
    }
  }

  test('preflightMedia：Content-Type / Accept / Content-Length', () => {
    const fixture = new ReaderFixture();
    const wrongType = new FakeRequest({ 'content-type': 'text/plain' });
    assert.equal(fixture.reader.preflightMedia(wrongType, fixture.response()), false);
    assert.equal(fixture.errors.at(-1)?.status, 415);
    const wrongAccept = new FakeRequest({ 'content-type': 'application/json', accept: 'text/plain' });
    assert.equal(fixture.reader.preflightMedia(wrongAccept, fixture.response()), false);
    assert.equal(fixture.errors.at(-1)?.status, 406);
    const tooLarge = new FakeRequest({ 'content-type': 'application/json', accept: 'application/json', 'content-length': '999' });
    assert.equal(fixture.reader.preflightMedia(tooLarge, fixture.response()), false);
    assert.equal(fixture.errors.at(-1)?.status, 413);
    assert.equal(tooLarge.resumeCalls, 1);
    const ok = new FakeRequest({ 'content-type': 'application/json', accept: 'application/json', 'content-length': '1' });
    assert.equal(fixture.reader.preflightMedia(ok, fixture.response()), true);
  });

  test('readJsonBody：合法单条/批量、坏 JSON、非法信封、批量 listen', async () => {
    const fixture = new ReaderFixture();
    const single = new FakeRequest();
    const pendingSingle = fixture.reader.readJsonBody(single, fixture.response());
    single.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
    assert.deepEqual((await pendingSingle)?.messages, [{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }]);
    const batch = new FakeRequest();
    const pendingBatch = fixture.reader.readJsonBody(batch, fixture.response());
    batch.end(JSON.stringify([{ jsonrpc: '2.0', method: 'a' }, { jsonrpc: '2.0', id: 2, method: 'b' }]));
    const batchBody = await pendingBatch;
    assert.equal(batchBody?.batch, true);
    assert.equal(batchBody?.messages.length, 2);
    const badJson = new FakeRequest();
    const pendingBad = fixture.reader.readJsonBody(badJson, fixture.response());
    badJson.end('{');
    assert.equal(await pendingBad, undefined);
    assert.equal(fixture.errors.at(-1)?.code, McpHttpBodyReader.ERROR_PARSE);
    const badEnvelope = new FakeRequest();
    const pendingEnvelope = fixture.reader.readJsonBody(badEnvelope, fixture.response());
    badEnvelope.end(JSON.stringify({ nope: true }));
    assert.equal(await pendingEnvelope, undefined);
    assert.equal(fixture.errors.at(-1)?.status, 400);
    const listenBatch = new FakeRequest();
    const pendingListen = fixture.reader.readJsonBody(listenBatch, fixture.response());
    listenBatch.end(
      JSON.stringify([
        {
          jsonrpc: '2.0',
          id: 3,
          method: McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN,
          params: {
            _meta: {
              [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
              [McpProtocol.META_CLIENT_CAPABILITIES]: {},
            },
          },
        },
      ]),
    );
    assert.equal(await pendingListen, undefined);
    assert.match(fixture.errors.at(-1)?.message ?? '', /单独请求/u);
  });

  test('注册请求监听器中途失败时移除已经安装的监听器', async () => {
    const fixture = new ReaderFixture();
    const request = new FakeRequest();
    request.on('newListener', (event) => {
      if (event === 'aborted') throw new Error('listener unavailable');
    });
    const before = request.eventNames();
    const result = await fixture.reader.readJsonBody(request, fixture.response());
    assert.equal(result, undefined);
    assert.deepEqual(fixture.errors.map(entry => entry.status), [400]);
    assert.match(fixture.errors[0]!.message, /listener unavailable/u);
    assert.deepEqual(request.eventNames(), before);
  });

  test('同一轮结束事件先触发断开时只返回一次失败并释放监听', async () => {
    const fixture = new ReaderFixture();
    const request = new FakeRequest();
    const before = request.eventNames();
    request.prependOnceListener('end', () => request.emit('aborted'));
    const result = fixture.reader.readJsonBody(request, fixture.response());
    request.emit('end');
    assert.equal(await result, undefined);
    assert.equal(fixture.errors.length, 1);
    assert.match(fixture.errors[0]!.message, /断开/u);
    assert.deepEqual(request.eventNames(), before);
  });

  test('readJsonBody：字节上限 / 客户端断开 / 流错误 / 读超时', async () => {
    const fixture = new ReaderFixture();
    const limited = new McpHttpBodyReader<FakeResponse>(
      McpHttp.normalizeHttpConfig({ host: '127.0.0.1', port: 0, bodyLimitBytes: 64, readTimeoutMs: 30 }),
      (_response, status, code, message) => {
        fixture.errors.push({ status, code, message });
      },
    );
    const tooLarge = new FakeRequest();
    const pendingLarge = limited.readJsonBody(tooLarge, fixture.response());
    tooLarge.write('x'.repeat(65));
    assert.equal(await pendingLarge, undefined);
    assert.equal(fixture.errors.at(-1)?.status, 413);
    const aborted = new FakeRequest();
    const pendingAborted = fixture.reader.readJsonBody(aborted, fixture.response());
    aborted.emit('aborted');
    assert.equal(await pendingAborted, undefined);
    assert.match(fixture.errors.at(-1)?.message ?? '', /断开/u);
    const failed = new FakeRequest();
    const pendingFailed = fixture.reader.readJsonBody(failed, fixture.response());
    failed.emit('error', new Error('socket error'));
    assert.equal(await pendingFailed, undefined);
    assert.match(fixture.errors.at(-1)?.message ?? '', /读取请求体失败/u);
    const timedOut = new FakeRequest();
    const pendingTimeout = fixture.reader.readJsonBody(timedOut, fixture.response());
    assert.equal(await pendingTimeout, undefined);
    assert.equal(fixture.errors.at(-1)?.status, McpHttpBodyReader.HTTP_TIMEOUT);
    assert.equal(McpHttpBodyReader.ERROR_PARSE, -32700);
    assert.equal(McpHttpBodyReader.ERROR_INVALID_REQUEST, -32600);
  });
});

describe('McpRequestContext', () => {
  test('legacy / modern / 非法 meta / 版本 / 能力 / clientInfo / trace', () => {
    assert.throws(() => McpRequestContext.parse({}), /缺少最新版协议必需的 _meta/);
    assert.throws(
      () => McpRequestContext.parse({ _meta: [] }),
      /_meta 必须是对象/u,
    );
    const codeOf = (params: Record<string, unknown>): number | undefined => {
      try {
        McpRequestContext.parse(params);
        return undefined;
      } catch (error) {
        return (error as { code?: number }).code;
      }
    };
    assert.equal(codeOf({ _meta: {} }), McpProtocol.ERROR_INVALID_PARAMS);
    assert.equal(codeOf({ _meta: { [McpProtocol.META_PROTOCOL_VERSION]: 5 } }), McpProtocol.ERROR_INVALID_PARAMS);
    assert.equal(codeOf({ _meta: { [McpProtocol.META_PROTOCOL_VERSION]: '  ' } }), McpProtocol.ERROR_INVALID_PARAMS);
    assert.equal(codeOf({ _meta: { [McpProtocol.META_PROTOCOL_VERSION]: '1999-01-01' } }), McpProtocol.ERROR_UNSUPPORTED_PROTOCOL_VERSION);
    assert.equal(codeOf({ _meta: { [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION } }), McpProtocol.ERROR_UNSUPPORTED_PROTOCOL_VERSION);
    const modern = McpRequestContext.parse({
      _meta: {
        [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
        [McpProtocol.META_CLIENT_CAPABILITIES]: { tools: {} },
        [McpProtocol.META_CLIENT_INFO]: { name: 'client', version: '1.0.0' },
        [McpProtocol.META_TRACEPARENT]: '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
      },
    });
    assert.equal(modern.modern, true);
    assert.equal(modern.clientInfo?.name, 'client');
    assert.equal(modern.trace?.traceparent, '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01');
    const noInfo = McpRequestContext.parse({
      _meta: {
        [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
        [McpProtocol.META_CLIENT_CAPABILITIES]: {},
        [McpProtocol.META_CLIENT_INFO]: { name: 'client' },
      },
    });
    assert.equal(noInfo.clientInfo, undefined);
  });
});

describe('McpSubscriptionService', () => {
  class Channel implements SubscriptionChannel {
    public readonly sent: RpcMessage[] = [];
    public closes = 0;

    public send(message: RpcMessage): void {
      this.sent.push(message);
    }

    public close(): void {
      this.closes += 1;
    }
  }

  class ServiceTransport implements Transport {
    public readonly shared: RpcMessage[] = [];
    public readonly channels = new Map<string, Channel>();
    public withSplit = true;

    public send(message: RpcMessage): void {
      this.shared.push(message);
    }

    public onMessage(): void {}

    public openSubscription(id: string | number): SubscriptionChannel | undefined {
      if (!this.withSplit) return undefined;
      const channel = new Channel();
      this.channels.set(String(id), channel);
      return channel;
    }
  }

  const modern = { modern: true, protocolVersion: McpProtocol.PROTOCOL_VERSION_V2, clientCapabilities: {} };

  test('listen：legacy 拒绝；过滤器形状校验；ack 走按请求通道', () => {
    const transport = new ServiceTransport();
    const service = new McpSubscriptionService(transport);
    assert.throws(() => service.listen({}, { modern: false, clientCapabilities: {} }, 1), /每请求 _meta/u);
    assert.throws(() => service.listen({ notifications: [] }, modern, 1), /过滤器必须是对象/u);
    assert.throws(
      () => service.listen({ notifications: { resourceSubscriptions: 'x' } }, modern, 1),
      /字符串数组/u,
    );
    service.listen({ notifications: { toolsListChanged: true, resourceSubscriptions: ['file:///a', 5, ''] } }, modern, 1);
    const channel = transport.channels.get('1');
    assert.equal(channel?.sent.length, 1);
    assert.equal((channel?.sent[0] as { method: string }).method, McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED);
    assert.equal(service.publish({ kind: 'toolsListChanged' }), 1);
    assert.equal(service.publish({ kind: 'promptsListChanged' }), 0);
    assert.equal(service.publish({ kind: 'resourcesListChanged' }), 0);
    assert.equal(service.publish({ kind: 'resourceUpdated', uri: 'file:///a' }), 1);
    assert.equal(service.publish({ kind: 'resourceUpdated', uri: 'file:///b' }), 0);
    service.cancel(1, '');
    assert.equal(channel?.closes, 1);
    service.cancel(999, '');
    service.cancel({}, '');
    assert.equal(service.closeAll(), 0);
  });

  test('listen：没有按请求分流时回落共享通道；容量超限转 -32603', () => {
    const transport = new ServiceTransport();
    transport.withSplit = false;
    const service = new McpSubscriptionService(transport);
    service.listen({}, modern, 7);
    assert.equal(transport.shared.length, 1);
    service.closeAll();
    assert.equal(transport.shared.length, 2);
    const tiny = new McpSubscriptionService(transport, 1);
    tiny.listen({}, modern, 11);
    assert.throws(() => tiny.listen({}, modern, 12), /上限/u);
  });
});

test('CR2 H6：客户端 id 不得占用内部流键域', () => {
  const rejected = McpHttp.normalizeHttpMessages({
    jsonrpc: '2.0',
    id: `${McpHttp.INTERNAL_STREAM_PREFIX}1`,
    method: 'tools/list',
  });
  assert.equal(rejected, undefined, '保留前缀域必须按非法消息拒绝');
  const accepted = McpHttp.normalizeHttpMessages({
    jsonrpc: '2.0',
    id: 'client-1',
    method: 'tools/list',
  });
  assert.equal(accepted?.length, 1);
});
