/**
 * P1 回归：HTTP upgrade 的 `head` 字节不得丢失。
 *
 * Node 把「握手请求 + 客户端在同一个 TCP 段里紧随其后的首帧」中的首帧字节作为
 * `upgrade` 事件的第三个参数（`head`）**一次性**交付；这些字节不会再经 socket 的
 * `'data'` 事件重投。修复前 `WsServer` 只接两个参数，构造连接时也没传 `initial`，
 * 于是对端把首条 JSON-RPC 请求与握手同段发出时，服务端永远收不到该请求、客户端挂起。
 *
 * 本判据直接把 head 交给 `upgrade` 事件，并断言：
 * 1. 首帧在 `onConnection` 注册 `onMessage` **之后**被投递（不是落进默认空回调）；
 * 2. 后续 `'data'` 帧照常投递且**不重复**投递 head 中的帧。
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Duplex } from 'node:stream';

import { WsFrameCodec } from '../../src/kernel/transport/wsFrameCodec.ts';
import { WsServer } from '../../src/kernel/transport/wsConnection/wsServer.ts';

/** 假 socket：可写侧收集本端写出的字节，可读侧由测试主动推入对端字节。 */
class FakeSocket extends Duplex {
  /** 本端写出的字节（握手应答 + 帧）。 */
  public readonly written: Buffer[] = [];

  /** @returns 无返回值（无真实读取源，靠 `inbound` 推入）。 */
  public override _read(): void {
    // 无操作。
  }

  /**
   * 收集写出的字节。
   * @param chunk 写入的分片。
   * @param _encoding 编码（未使用）。
   * @param callback 完成回调。
   * @returns 无返回值。
   */
  public override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error) => void,
  ): void {
    this.written.push(Buffer.from(chunk));
    callback();
  }

  /**
   * 从可读侧推入对端字节。
   * @param bytes 原始字节。
   * @returns 无返回值。
   */
  public inbound(bytes: Buffer): void {
    this.push(bytes);
  }

  /**
   * 已写出的全部字节（拼接）。
   * @returns 拼接缓冲。
   */
  public outbound(): Buffer {
    return Buffer.concat(this.written);
  }
}

/** 合法的 WS 升级请求头（版本固定 13、Upgrade 为 websocket）。 */
const VALID_HEADERS: Readonly<Record<string, string>> = {
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
  upgrade: 'websocket',
  'sec-websocket-version': '13',
};

/**
 * 构造最小升级请求桩。
 * @param headers 请求头。
 * @returns 只提供 `url` / `headers` 的 IncomingMessage。
 */
const upgradeRequest = (headers: Readonly<Record<string, string>>): IncomingMessage =>
  ({ url: '/ws', headers } as unknown as IncomingMessage);

/**
 * 构造服务端 + 假 socket，并让 `onConnection` 记录收到的消息。
 * @returns 服务器、服务端对象、socket 与消息数组。
 */
const setup = (): {
  readonly server: Server;
  readonly serverSide: WsServer;
  readonly socket: FakeSocket;
  readonly messages: string[];
} => {
  const server = createServer();
  const messages: string[] = [];
  const serverSide = new WsServer(server, (connection) => {
    connection.onMessage = (text) => messages.push(text);
  });
  return { server, serverSide, socket: new FakeSocket(), messages };
};

/** 等一轮宏任务，让流把推入的字节派发给 `'data'` 监听者。 */
const tick = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

test('upgrade 的 head 字节在 onConnection 注册后投递，且后续帧不重复', async () => {
  const { server, serverSide, socket, messages } = setup();
  assert.ok(serverSide instanceof WsServer);
  const first = '{"jsonrpc":"2.0","id":1,"method":"ping"}';
  const second = '{"jsonrpc":"2.0","id":2,"method":"ping"}';
  // 模拟「握手与首帧同段到达」：head 直接是完整客户端帧（已按 RFC6455 掩码）。
  const head = WsFrameCodec.buildDataFrame(Buffer.from(first), 0x1, 'client');
  server.emit('upgrade', upgradeRequest(VALID_HEADERS), socket, head);

  assert.deepStrictEqual(
    messages,
    [first],
    'head 中的完整帧必须在 onMessage 注册后投递（修复前这里为空 ⇒ 客户端挂起）',
  );
  const handshake = socket.outbound().toString('utf8');
  assert.ok(handshake.startsWith('HTTP/1.1 101 Switching Protocols\r\n'), '必须回 101');
  assert.match(handshake, /Sec-WebSocket-Accept: /u, '必须回 Sec-WebSocket-Accept');

  // 连接建立后的普通 data 帧照常投递；head 不得被 flush 二次交付。
  socket.inbound(WsFrameCodec.buildDataFrame(Buffer.from(second), 0x1, 'client'));
  await tick();
  assert.deepStrictEqual(messages, [first, second], 'head 与后续帧各投递一次，顺序不变');
  socket.destroy();
});

test('握手校验：缺少 Upgrade: websocket ⇒ 400（不得凭 Sec-WebSocket-Key 回 101）', () => {
  const { server, socket } = setup();
  const headers: Record<string, string> = {
    'sec-websocket-key': 'k',
    'sec-websocket-version': '13',
  };
  server.emit('upgrade', upgradeRequest(headers), socket, Buffer.alloc(0));

  const response = socket.outbound().toString('utf8');
  assert.ok(response.startsWith('HTTP/1.1 400 Bad Request\r\n'), '缺 Upgrade 头必须回 400');
  assert.ok(!response.includes('101 Switching Protocols'), '不得回 101');
  assert.strictEqual(socket.destroyed, true, '拒绝握手后必须销毁 socket');
});

test('握手校验：Sec-WebSocket-Version 非 13 ⇒ 426 + 版本提示头', () => {
  const { server, socket } = setup();
  const headers: Record<string, string> = {
    'sec-websocket-key': 'k',
    upgrade: 'websocket',
    'sec-websocket-version': '8',
  };
  server.emit('upgrade', upgradeRequest(headers), socket, Buffer.alloc(0));

  const response = socket.outbound().toString('utf8');
  assert.ok(
    response.startsWith('HTTP/1.1 426 Upgrade Required\r\n'),
    '不支持的版本必须回 426（RFC6455 §4.2.2）',
  );
  assert.match(response, /^Sec-WebSocket-Version: 13$/mu, '426 必须告知支持版本');
  assert.strictEqual(socket.destroyed, true, '拒绝握手后必须销毁 socket');
});
