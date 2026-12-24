// M27 兼容层清零判据——SDK 客户端族重审迁入 + 凭据打码单一事实源。
// 覆盖：SdkClient（call roundtrip / RPC error / 超时 / 通知订阅与退订 / close 失败传播 /
// 就绪前关闭 S14 形态 / 坏帧忽略）、WebSocketSdkSocket（事件映射 / 工厂注入 / 全局缺失
// fail-closed）、SecretRedactor（递归打码 / 容器过滤 / auth 整遮 / maskKey 口径 / 原对象不动）。
import { test } from 'vitest';
import assert from 'node:assert/strict';

import {
  SdkClient,
} from '../../src/kernel/rpc/sdkClient.ts';
import {
  WebSocketSdkSocket,
  type MinimalWebSocket,
} from '../../src/kernel/transport/webSocketSdkSocket.ts';
import { SecretRedactor } from '../../src/foundation/secretRedactor.ts';
import type { SdkSocket } from '../../src/contracts/ports/server/sdkSocket.ts';
import { jsonRpc } from '../../src/contracts/server/jsonRpc.ts';

/** 内存假 socket（可编程回放：服务端按注册的处理器应答 / 推通知）。 */
class FakeSocket implements SdkSocket {
  public readonly sent: string[] = [];
  public openHandler: (() => void) | undefined;
  public messageHandler: ((text: string) => void) | undefined;
  public closeHandler: (() => void) | undefined;
  public errorHandler: ((error: Error) => void) | undefined;
  public closed = false;
  /** 服务端行为：收到请求帧时按 id 回 result（或注入错误）。 */
  public respondWith: (method: string, params: Record<string, unknown>) => unknown = () => ({});
  public errorToReply: { code: number; message: string } | undefined;
  /** 静默模式：请求帧只记录不回话（测超时 / close 打断挂起）。 */
  public silent = false;
  /** open 前就 close 的 S14 形态开关（close 延迟到微任务，等 bindSocket 注册齐回调）。 */
  public closeBeforeOpen = false;

  public send(text: string): void {
    this.sent.push(text);
    if (this.silent) return;
    const message = jsonRpc.parse(text);
    if (message === undefined || !('method' in message)) return;
    const request = message as { id: number | string; method: string; params?: Record<string, unknown> };
    const result = this.errorToReply === undefined
      ? this.respondWith(request.method, request.params ?? {})
      : undefined;
    const reply = this.errorToReply !== undefined
      ? { jsonrpc: '2.0', id: request.id, error: this.errorToReply }
      : { jsonrpc: '2.0', id: request.id, result };
    queueMicrotask(() => this.messageHandler?.(JSON.stringify(reply)));
  }

  public close(): void {
    this.closed = true;
    this.closeHandler?.();
  }

  public onOpen(handler: () => void): void {
    this.openHandler = handler;
    if (this.closeBeforeOpen) {
      // S14 形态：close 回调在 bindSocket 里晚于 onOpen 注册——延迟到微任务才触发。
      queueMicrotask(() => this.closeHandler?.());
    }
  }

  public onMessage(handler: (text: string) => void): void {
    this.messageHandler = handler;
  }

  public onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  public onError(handler: (error: Error) => void): void {
    this.errorHandler = handler;
  }

  /** 测试驱动：模拟连接建立。 */
  public emulateOpen(): void {
    this.openHandler?.();
  }

  /** 测试驱动：服务端推一条通知。 */
  public emulateNotification(event: string, params: Record<string, unknown>): void {
    this.messageHandler?.(JSON.stringify({ jsonrpc: '2.0', method: event, params }));
  }
}

test('SdkClient：call roundtrip + ready 语义（open 前 call 挂起、open 后放行）', async () => {
  const socket = new FakeSocket();
  socket.respondWith = (method, params) => ({ echo: method, doubled: (params['n'] as number) * 2 });
  const client = new SdkClient({ socket });
  let ready = false;
  void client.ready().then(() => {
    ready = true;
  });
  const pendingCall = client.call<{ echo: string; doubled: number }>('demo.double', { n: 21 });
  // open 前：帧已发出但应答要等连接就绪后才开始计时——先放开连接。
  socket.emulateOpen();
  await client.ready();
  assert.equal(ready, true);
  const result = await pendingCall;
  assert.deepEqual(result, { echo: 'demo.double', doubled: 42 });
  assert.match(socket.sent[0] ?? '', /"demo\.double"/u);
});

test('SdkClient：RPC error 抛错、超时抛错、坏帧忽略', async () => {
  const socket = new FakeSocket();
  socket.errorToReply = { code: -32601, message: 'method not found' };
  const client = new SdkClient({ socket });
  socket.emulateOpen();
  await client.ready();
  await assert.rejects(() => client.call('nope', {}), /-32601.*method not found/u);

  // 超时：假 socket 静默（不回话）。
  const silent = new FakeSocket();
  silent.silent = true;
  const impatient = new SdkClient({ socket: silent, timeoutMs: 30 });
  silent.emulateOpen();
  await impatient.ready();
  await assert.rejects(() => impatient.call('slow', {}), /SDK 请求超时/u);

  // 坏帧 / 非 JSON：不炸、不影响后续调用。
  const good = new FakeSocket();
  good.respondWith = () => 'ok';
  const client3 = new SdkClient({ socket: good });
  good.emulateOpen();
  good.messageHandler?.('not-json-at-all');
  good.messageHandler?.(JSON.stringify({ jsonrpc: '2.0', method: 'orphan-notify' }));
  assert.equal(await client3.call('ping', {}), 'ok');
});

test('SdkClient：通知订阅/退订 + close 使挂起请求立即失败并关 socket', async () => {
  const socket = new FakeSocket();
  socket.silent = true;
  const client = new SdkClient({ socket, timeoutMs: 200 });
  const seen: Record<string, unknown>[] = [];
  const off = client.on('memory.changed', (params) => seen.push(params));
  socket.emulateOpen();
  socket.emulateNotification('memory.changed', { seq: 1 });
  socket.emulateNotification('memory.changed', { seq: 2 });
  off();
  socket.emulateNotification('memory.changed', { seq: 3 });
  assert.deepEqual(seen, [{ seq: 1 }, { seq: 2 }]);

  // close：挂起请求立即失败（不等超时）。call() 的注册发生在 await opened 的微任务续体里，
  // 让出两个微任务刻确保请求已注册，再 close 才测的是「close 打断挂起」而不是「close 早于注册」。
  const hanging = client.call('never.answers', {});
  await Promise.resolve();
  await Promise.resolve();
  client.close();
  await assert.rejects(() => hanging, /SDK 连接已关闭/u);
  assert.equal(socket.closed, true);
});

test('SdkClient：就绪前关闭必须兑现 opened（S14 形态，不得永久挂起）', async () => {
  const socket = new FakeSocket();
  socket.closeBeforeOpen = true;
  const client = new SdkClient({ socket });
  await assert.rejects(() => client.ready(), /就绪前关闭/u);
  await assert.rejects(() => client.call('x', {}), /就绪前关闭/u);
});

test('WebSocketSdkSocket：四事件映射 + 工厂注入 + 全局缺失 fail-closed', () => {
  // 事件映射：WHATWG on* 回调 → SdkSocket 四订阅。
  const raw: MinimalWebSocket = {
    send: () => {},
    close: () => {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  const socket = new WebSocketSdkSocket(raw);
  let opened = false;
  let message = '';
  let closed = false;
  let error: Error | undefined;
  socket.onOpen(() => {
    opened = true;
  });
  socket.onMessage((text) => {
    message = text;
  });
  socket.onClose(() => {
    closed = true;
  });
  socket.onError((e) => {
    error = e;
  });
  raw.onopen?.({});
  raw.onmessage?.({ data: { binary: 'payload' } }); // 非 string data 经 String() 归一
  raw.onclose?.();
  raw.onerror?.(new Error('boom'));
  assert.equal(opened, true);
  assert.equal(message, '[object Object]');
  assert.equal(closed, true);
  assert.equal(error?.message, 'boom');
  // 非 Error 事件包装为固定文案。
  let wrapped: Error | undefined;
  socket.onError((e) => {
    wrapped = e;
  });
  raw.onerror?.('oops');
  assert.equal(wrapped?.message, 'WebSocket 错误');

  // 工厂注入 + 全局缺失。
  const viaFactory = WebSocketSdkSocket.connect('ws://x', () => raw);
  assert.equal(viaFactory instanceof WebSocketSdkSocket, true);
  const saved = (globalThis as { WebSocket?: unknown }).WebSocket;
  delete (globalThis as { WebSocket?: unknown }).WebSocket;
  try {
    assert.throws(() => WebSocketSdkSocket.connect('ws://x'), /全局 WebSocket/u);
  } finally {
    if (saved !== undefined) (globalThis as { WebSocket?: unknown }).WebSocket = saved;
  }
});

test('SecretRedactor：递归打码 / env·headers 只遮凭据名 / auth 整遮 / maskKey 口径 / 原对象不动', () => {
  const original = {
    model: 'gpt-x',
    apiKey: 'sk-abc123',
    nested: { Authorization: 'Bearer x', keep: 1 },
    env: { PATH: '/usr/bin', ATTESTKERN_TOKEN: 'leak-me', HOME: '/home/a' },
    headers: { 'X-Trace': 't1', Secret: 's' },
    auth: { type: 'oauth', anything: 'goes' },
    list: [{ password: 'p' }, { plain: 2 }],
  };
  const out = SecretRedactor.redact(original) as Record<string, unknown>;
  assert.equal(out['apiKey'], '<redacted>');
  assert.deepEqual(out['nested'], { Authorization: '<redacted>', keep: 1 });
  assert.deepEqual(out['env'], { PATH: '/usr/bin', ATTESTKERN_TOKEN: '<redacted>', HOME: '/home/a' });
  assert.deepEqual(out['headers'], { 'X-Trace': 't1', Secret: '<redacted>' });
  assert.equal(out['auth'], '<redacted>'); // 整块遮
  assert.deepEqual(out['list'], [{ password: '<redacted>' }, { plain: 2 }]);
  // 原对象不被修改（深拷贝语义）。
  assert.equal(original.apiKey, 'sk-abc123');
  assert.equal((original.nested as { Authorization: string }).Authorization, 'Bearer x');

  // maskKey：长 Key 前 3 后 4，短 Key 全遮。
  // 2026-11-12 审计 P2（M52）：口径收紧——<12 字符的键保留前后共 7 字符几乎不遮
  // （9-11 字符键只遮 2-4 字符），低熵短凭据一律全遮。
  assert.equal(SecretRedactor.maskKey('sk-1234567890abcdef'), 'sk-****cdef');
  assert.equal(SecretRedactor.maskKey('short'), '****');
  assert.equal(SecretRedactor.maskKey('12345678'), '****');
  assert.equal(SecretRedactor.maskKey('123456789'), '****');
  assert.equal(SecretRedactor.maskKey('123456789ab'), '****');
  assert.equal(SecretRedactor.maskKey('123456789abc'), '123****9abc');
});
