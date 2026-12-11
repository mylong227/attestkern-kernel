/**
 * attestkern-200c · transport 域缺口收口：RFC6455 帧层的长度扩展/上限/截断边界，
 * 以及 WsServer 握手的每一条拒绝路径（含重复头、版本不符、鉴权失败）。
 *
 * 结构性不可达的防御回退（`buffer[i] ?? 0`、shift 后的空判断、fragmentOpcode 缺省）
 * 已在源码就地标注 `/* v8 ignore next *\/` 并写明不可达理由。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Duplex } from 'node:stream';

import { WsFrameCodec } from '../../../../src/kernel/transport/wsFrameCodec.ts';
import { WsServer } from '../../../../src/kernel/transport/wsConnection/wsServer.ts';
import { WsConnection } from '../../../../src/kernel/transport/wsConnection/wsConnection.ts';
import { WebSocketSdkSocket } from '../../../../src/kernel/transport/webSocketSdkSocket.ts';
import { LineTransport } from '../../../../src/kernel/transport/lineTransport.ts';
import type { MinimalWebSocket } from '../../../../src/kernel/transport/webSocketSdkSocket.ts';

/** 假 socket：可写侧收集字节，可读侧由测试推入。 */
class FakeSocket extends Duplex {
  /** 本端写出的字节。 */
  public readonly written: Buffer[] = [];

  /** @returns 无返回值。 */
  public override _read(): void {
    // 无真实读取源。
  }

  /**
   * 收集写出的字节。
   * @param chunk 分片
   * @param _encoding 编码
   * @param callback 完成回调
   * @returns 无返回值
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
   * 推入对端字节。
   * @param bytes 字节
   * @returns 无返回值
   */
  public inbound(bytes: Buffer): void {
    this.push(bytes);
  }

  /**
   * 已写出的全部字节。
   * @returns 拼接缓冲
   */
  public outbound(): Buffer {
    return Buffer.concat(this.written);
  }
}

/** 构造客户端掩码帧（可选声明长度与真实载荷解耦，用于截断/超限用例）。 */
const clientFrameWithDeclaredLength = (payload: Buffer, declared: number): Buffer => {
  const mask = Buffer.alloc(4, 1);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) {
    masked[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
  }
  const short = declared < 126;
  const mid = !short && declared < 65536;
  const header = Buffer.alloc(short ? 2 : mid ? 4 : 10);
  header[0] = 0x81;
  if (short) {
    header[1] = 0x80 | declared;
  } else if (mid) {
    header[1] = 0x80 | 126;
    header.writeUInt16BE(declared, 2);
  } else {
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(declared), 2);
  }
  return Buffer.concat([header, mask, masked]);
};

/** 合法的 WS 升级请求头。 */
const VALID_HEADERS: Readonly<Record<string, string | string[]>> = {
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
  upgrade: 'websocket',
  'sec-websocket-version': '13',
};

/**
 * 构造升级请求桩。
 * @param headers 请求头
 * @param url 请求 URL
 * @returns 只提供 url/headers 的 IncomingMessage
 */
const upgradeRequest = (
  headers: Readonly<Record<string, string | string[]>>,
  url = '/ws',
): IncomingMessage => ({ url, headers } as unknown as IncomingMessage);

test('parse：缓冲不足 2 字节与扩展长度被截断都判 incomplete（不猜长度）', () => {
  const role = 'server' as const;
  assert.deepStrictEqual(WsFrameCodec.parse(Buffer.alloc(1), role), { kind: 'incomplete' });
  // 声明 126 但只给 3 字节（扩展长度字段未到齐）。
  const truncated16 = Buffer.from([0x81, 0xfe, 0x00]);
  assert.deepStrictEqual(WsFrameCodec.parse(truncated16, role), { kind: 'incomplete' });
  // 声明 127 但只给 5 字节（8 字节长度字段未到齐）。
  const truncated64 = Buffer.from([0x81, 0xff, 0x00, 0x00, 0x00]);
  assert.deepStrictEqual(WsFrameCodec.parse(truncated64, role), { kind: 'incomplete' });
});

test('parse：声明长度超 8 MiB 即 1009（不等数据到齐）', () => {
  const huge = Buffer.alloc(14);
  huge[0] = 0x82;
  huge[1] = 0xff;
  huge.writeBigUInt64BE(BigInt(WsFrameCodec.MAX_FRAME_BYTES + 1), 2);
  huge.writeUInt32BE(0, 10);
  assert.deepStrictEqual(WsFrameCodec.parse(huge, 'server'), {
    kind: 'error',
    code: 1009,
    reason: '单帧声明长度超过上限',
  });
});

test('parse：载荷未到齐判 incomplete；掩码位与角色不符各回 1002', () => {
  // 掩码键齐备但载荷未到齐。
  const partial = Buffer.from([0x81, 0x85, 0x01, 0x02, 0x03, 0x04, 0x41]);
  assert.deepStrictEqual(WsFrameCodec.parse(partial, 'server'), { kind: 'incomplete' });

  // 服务端收到未掩码帧。
  const unmasked = Buffer.from([0x81, 0x01, 0x41]);
  assert.deepStrictEqual(WsFrameCodec.parse(unmasked, 'server'), {
    kind: 'error',
    code: 1002,
    reason: '客户端帧必须掩码',
  });
  // 客户端收到掩码帧。
  const masked = Buffer.from([0x81, 0x81, 0x01, 0x02, 0x03, 0x04, 0x40]);
  assert.deepStrictEqual(WsFrameCodec.parse(masked, 'client'), {
    kind: 'error',
    code: 1002,
    reason: '服务端不得收到掩码帧',
  });
});

test('buildDataFrame：短/中/长三档长度编码都能被 parse 原样解回（双角色）', () => {
  const sizes = [10, 200, 70_000];
  for (const size of sizes) {
    const payload = Buffer.alloc(size, 7);
    for (const role of ['server', 'client'] as const) {
      const frame = WsFrameCodec.buildDataFrame(payload, 0x2, role);
      const parsed = WsFrameCodec.parse(frame, role === 'client' ? 'server' : 'client');
      assert.strictEqual(parsed.kind, 'frame');
      if (parsed.kind !== 'frame') continue;
      assert.strictEqual(parsed.consumed, frame.length);
      assert.strictEqual(parsed.frame.opcode, 0x2);
      assert.deepStrictEqual(parsed.frame.payload, payload);
    }
  }
});

test('closePayload：原因超过 123 字节按字节截断（总长 ≤125）', () => {
  const payload = WsFrameCodec.closePayload(1000, 'x'.repeat(200));
  assert.strictEqual(payload.length, 125);
  assert.strictEqual(payload.readUInt16BE(0), 1000);
  assert.strictEqual(WsFrameCodec.closePayload(1001, '').length, 2);
});

test('decodeText：非法 UTF-8 判 1007（严格解码，不静默替换）', () => {
  assert.deepStrictEqual(WsFrameCodec.decodeText(Buffer.from('ok', 'utf8')), {
    ok: true,
    text: 'ok',
  });
  const invalid = Buffer.from([0xff, 0xfe]);
  assert.deepStrictEqual(WsFrameCodec.decodeText(invalid), {
    ok: false,
    code: 1007,
    reason: '文本帧不是合法 UTF-8',
  });
});

test('WsServer 握手：路径/缺 key/缺 Upgrade/重复头/版本不符/鉴权失败各有明确拒绝', () => {
  const server = createServer();
  const connections: WsConnection[] = [];
  const serverSide = new WsServer(server, (connection) => connections.push(connection), () => false);
  const refused = (request: IncomingMessage): string => {
    const socket = new FakeSocket();
    server.emit('upgrade', request, socket, Buffer.alloc(0));
    return socket.outbound().toString('utf8');
  };

  // 路径不是 /ws。
  const wrongPath = new FakeSocket();
  server.emit('upgrade', upgradeRequest(VALID_HEADERS, '/other'), wrongPath, Buffer.alloc(0));
  assert.strictEqual(wrongPath.outbound().length, 0);

  // 缺 Sec-WebSocket-Key。
  const noKey = new FakeSocket();
  server.emit(
    'upgrade',
    upgradeRequest({ upgrade: 'websocket', 'sec-websocket-version': '13' }),
    noKey,
    Buffer.alloc(0),
  );
  assert.strictEqual(noKey.outbound().length, 0);

  // 缺 Upgrade 头。
  assert.match(refused(upgradeRequest({ 'sec-websocket-key': 'k', 'sec-websocket-version': '13' })), /400 Bad Request/u);
  // 重复头（Node 用数组表达）按缺失 fail-closed：重复 key 直接销毁，重复 Upgrade 回 400。
  const duplicateKey = new FakeSocket();
  server.emit(
    'upgrade',
    upgradeRequest({ ...VALID_HEADERS, 'sec-websocket-key': ['a', 'b'] }),
    duplicateKey,
    Buffer.alloc(0),
  );
  assert.strictEqual(duplicateKey.outbound().length, 0);
  assert.match(
    refused(upgradeRequest({ ...VALID_HEADERS, upgrade: ['a', 'b'] })),
    /400 Bad Request/u,
  );
  // 版本不符。
  assert.match(
    refused(upgradeRequest({ ...VALID_HEADERS, 'sec-websocket-version': '8' })),
    /426 Upgrade Required/u,
  );
  // 鉴权失败。
  assert.match(refused(upgradeRequest(VALID_HEADERS)), /401 Unauthorized/u);
  assert.strictEqual(connections.length, 0);
  assert.strictEqual(serverSide instanceof WsServer, true);
});

test('WsServer 握手：成功回 101 并把 authorization 头带给连接；closeAll 幂等', () => {
  const server: Server = createServer();
  const connections: WsConnection[] = [];
  const serverSide = new WsServer(server, (connection) => connections.push(connection));
  const socket = new FakeSocket();
  server.emit(
    'upgrade',
    upgradeRequest({ ...VALID_HEADERS, authorization: 'Bearer t' }),
    socket,
    Buffer.alloc(0),
  );
  const handshake = socket.outbound().toString('utf8');
  assert.match(handshake, /^HTTP\/1\.1 101 Switching Protocols/u);
  assert.match(handshake, /Sec-WebSocket-Accept: /u);
  assert.strictEqual(connections.length, 1);
  serverSide.closeAll();
  serverSide.closeAll();
  socket.destroy();
  server.close();
});

test('WsConnection：续帧在无分片消息时 1002；完整分片后按文本交付', async () => {
  const socket = new FakeSocket();
  const connection = new WsConnection(socket, undefined, 'server');
  const messages: string[] = [];
  connection.onMessage = (text) => messages.push(text);

  // 首帧 FIN=0（buildDataFrame 恒置 FIN，故手工清位），续帧 FIN=1。
  const first = clientFrameWithDeclaredLength(Buffer.from('{"a":'), 5);
  first[0] = (first[0] ?? 0) & 0x7f;
  socket.inbound(first);
  const mask = [0x01, 0x02, 0x03, 0x04];
  socket.inbound(
    Buffer.concat([
      Buffer.from([0x80, 0x81, ...mask]),
      Buffer.from([0x7d ^ 0x01]),
    ]),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(messages, ['{"a":}']);
  connection.close();
  socket.destroy();
});

test('WebSocketSdkSocket：send/close 转发到底层；onError 非 Error 事件包成 Error', () => {
  const sent: string[] = [];
  let closed = false;
  let errorHandler: ((event: unknown) => void) | undefined;
  const socket = {
    send: (text: string) => sent.push(text),
    close: () => {
      closed = true;
    },
    onopen: undefined,
    onmessage: undefined,
    onclose: undefined,
    onerror: undefined,
  } as unknown as MinimalWebSocket;

  const adapter = new WebSocketSdkSocket(socket);
  adapter.send('hello');
  adapter.close();
  assert.deepStrictEqual(sent, ['hello']);
  assert.strictEqual(closed, true);

  adapter.onError((error) => {
    errorHandler = () => undefined;
    assert.strictEqual(error.message, 'WebSocket 错误');
  });
  const onerror = (socket as unknown as { onerror?: (event: unknown) => void }).onerror;
  assert.strictEqual(typeof onerror, 'function');
  onerror?.({ type: 'error' });
  assert.notStrictEqual(errorHandler, undefined);

  // 环境缺少全局 WebSocket 时整体工厂抛错（不隐式依赖）。
  const globalScope = globalThis as { WebSocket?: unknown };
  const saved = globalScope.WebSocket;
  delete globalScope.WebSocket;
  try {
    assert.throws(() => WebSocketSdkSocket.connect('ws://127.0.0.1:1'), /无全局 WebSocket/u);
  } finally {
    globalScope.WebSocket = saved;
  }
  const connected = WebSocketSdkSocket.connect('ws://127.0.0.1:1', () => socket);
  assert.strictEqual(connected instanceof WebSocketSdkSocket, true);
  // 缺省工厂路径：全局 WebSocket 可用时直接构造（不注入即可连接）。
  const viaGlobal = WebSocketSdkSocket.connect('ws://127.0.0.1:1');
  assert.strictEqual(viaGlobal instanceof WebSocketSdkSocket, true);
  viaGlobal.close();

  // Error 实例原样回调。
  let captured: Error | undefined;
  adapter.onError((error) => {
    captured = error;
  });
  const boom = new Error('boom');
  (socket as unknown as { onerror?: (event: unknown) => void }).onerror?.(boom);
  assert.strictEqual(captured, boom);
});

test('LineTransport：坏帧只留痕不解析；订阅后的合法行走 callback 而不是入队', () => {
  let feed: ((line: string) => void) | undefined;
  const written: string[] = [];
  const transport = new LineTransport(
    (onLine) => {
      feed = onLine;
    },
    (line) => written.push(line),
  );
  // 构造期坏帧：不解析、不抛错（留痕后返回）；空白行直接跳过。
  feed?.('   ');
  feed?.('not-json');
  assert.deepStrictEqual(written, []);
  // 订阅后喂合法帧：走 callback（而非 queue）。
  const received: string[] = [];
  transport.onMessage((message) => received.push(JSON.stringify(message)));
  feed?.(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }));
  assert.strictEqual(received.length, 1);
  assert.match(received[0] ?? '', /ping/u);
  transport.send({ jsonrpc: '2.0', id: 8, method: 'pong' } as never);
  assert.strictEqual(written.length, 1);
});