/**
 * wave5 sweep：`transport/wsConnection/wsServer` 握手与关闭路径。
 *
 * 用 EventEmitter + 假 socket 驱动 upgrade 事件；不监听端口、不建真实 TCP。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'vitest';

import { WsServer } from '../../../../src/kernel/transport/wsConnection/wsServer.ts';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WsConnection } from '../../../../src/kernel/transport/wsConnection/wsConnection.ts';

/** 假 socket：只实现 WsServer / WsConnection 真正用到的面。 */
class FakeSocket extends EventEmitter {
  public readonly written: string[] = [];
  public destroyed = false;

  public write(chunk: string | Buffer): boolean {
    this.written.push(String(chunk));
    return true;
  }

  public destroy(): void {
    this.destroyed = true;
    this.emit('close');
  }

  public end(): void {
    // WsConnection.close 会回写关闭帧；假 socket 不落任何实际 IO。
  }
}

class FakeHttpServer extends EventEmitter {}

const fakeServer = (): Server => new FakeHttpServer() as unknown as Server;
const fakeSocket = (): Duplex => new FakeSocket() as unknown as Duplex;

const requestOf = (
  url: string,
  headers: Record<string, string | string[] | undefined>,
): IncomingMessage =>
  ({ url, headers }) as unknown as IncomingMessage;

test('wsServer：合法握手写 101、登记 socket、回调接管并 flush', () => {
  const http = fakeServer();
  const connections: WsConnection[] = [];
  const server = new WsServer(
    http,
    (connection) => connections.push(connection),
    () => true,
  );
  const socket = fakeSocket() as unknown as FakeSocket;
  http.emit(
    'upgrade',
    requestOf('/ws?token=abc', {
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      upgrade: 'WebSocket',
      'sec-websocket-version': '13',
      authorization: 'Bearer t',
    }),
    socket,
    Buffer.alloc(0),
  );
  assert.equal(connections.length, 1);
  assert.equal(connections[0]?.authorization, 'Bearer t');
  assert.match(socket.written[0] ?? '', /^HTTP\/1\.1 101 Switching Protocols/u);
  assert.match(socket.written[0] ?? '', /Sec-WebSocket-Accept: /u);

  server.closeAll();
  assert.equal(socket.destroyed, true);
  server.closeAll();
});

test('wsServer：路径 / key 非法直接销毁；重复头按缺失处理', () => {
  const http = fakeServer();
  const server = new WsServer(http, () => undefined);
  void server;

  for (const [url, headers] of [
    ['/other', { 'sec-websocket-key': 'k', upgrade: 'websocket', 'sec-websocket-version': '13' }],
    ['/ws', { upgrade: 'websocket', 'sec-websocket-version': '13' }],
    ['/ws', { 'sec-websocket-key': ['a', 'b'], upgrade: 'websocket', 'sec-websocket-version': '13' }],
  ] as const) {
    const socket = fakeSocket() as unknown as FakeSocket;
    http.emit('upgrade', requestOf(url, headers as Record<string, string>), socket, Buffer.alloc(0));
    assert.equal(socket.destroyed, true, url);
    assert.equal(socket.written.length, 0, url);
  }
});

test('wsServer：Upgrade/版本不符回 400 / 426', () => {
  const http = fakeServer();
  const server = new WsServer(http, () => undefined);
  void server;

  const badUpgrade = fakeSocket() as unknown as FakeSocket;
  http.emit(
    'upgrade',
    requestOf('/ws', { 'sec-websocket-key': 'k', upgrade: 'h2c', 'sec-websocket-version': '13' }),
    badUpgrade,
    Buffer.alloc(0),
  );
  assert.match(badUpgrade.written[0] ?? '', /^HTTP\/1\.1 400 Bad Request/u);
  assert.equal(badUpgrade.destroyed, true);

  const missingVersion = fakeSocket() as unknown as FakeSocket;
  http.emit(
    'upgrade',
    requestOf('/ws', { 'sec-websocket-key': 'k', upgrade: 'websocket' }),
    missingVersion,
    Buffer.alloc(0),
  );
  assert.match(missingVersion.written[0] ?? '', /^HTTP\/1\.1 400 Bad Request/u);

  const oldVersion = fakeSocket() as unknown as FakeSocket;
  http.emit(
    'upgrade',
    requestOf('/ws', { 'sec-websocket-key': 'k', upgrade: 'websocket', 'sec-websocket-version': '12' }),
    oldVersion,
    Buffer.alloc(0),
  );
  assert.match(oldVersion.written[0] ?? '', /^HTTP\/1\.1 426 Upgrade Required/u);
  assert.match(oldVersion.written[0] ?? '', /Sec-WebSocket-Version: 13/u);
  assert.equal(oldVersion.destroyed, true);
});

test('wsServer：鉴权失败回 401 而不是静默断开', () => {
  const http = fakeServer();
  const server = new WsServer(http, () => undefined, () => false);
  void server;
  const socket = fakeSocket() as unknown as FakeSocket;
  http.emit(
    'upgrade',
    requestOf('/ws', { 'sec-websocket-key': 'k', upgrade: 'websocket', 'sec-websocket-version': '13' }),
    socket,
    Buffer.alloc(0),
  );
  assert.match(socket.written[0] ?? '', /^HTTP\/1\.1 401 Unauthorized/u);
  assert.equal(socket.destroyed, true);
});

test('wsServer：socket close 自动出册，closeAll 幂等', () => {
  const http = fakeServer();
  const server = new WsServer(http, () => undefined);
  const socket = fakeSocket() as unknown as FakeSocket;
  http.emit(
    'upgrade',
    requestOf('/ws', { 'sec-websocket-key': 'k', upgrade: 'websocket', 'sec-websocket-version': '13' }),
    socket,
    Buffer.alloc(0),
  );
  socket.emit('close');
  server.closeAll();
  assert.equal(socket.destroyed, false);
});
