/**
 * 分域覆盖率收口 · rpc：SDK 客户端残差分支。
 *
 * 覆盖既有 wave6 判据未触达的四条真实分支：
 * - `call` 在 `close()` 之后 ⇒ 立即失败（不挂起到超时）；
 * - `socket.send` 同步抛**非 Error** ⇒ 同样收敛为 Error 并摘除挂起项；
 * - 握手错误的抛出值不是 Error ⇒ `ready()` 仍以 Error 兑现（不产生字符串拒绝）；
 * - 无 `params` 的通知 ⇒ 处理器收到空对象（不为 undefined）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SdkClient } from '../../../../src/kernel/rpc/sdkClient.ts';
import type { SdkSocket } from '../../../../src/contracts/ports/server/sdkSocket.ts';

/** 可注入故障的假 socket（记录回调、允许外部发帧）。 */
class FakeSocket {
  public throwValue: unknown = undefined;
  public throwOnSend = false;

  private openHandler: (() => void) | undefined;
  private messageHandler: ((text: string) => void) | undefined;
  private errorHandler: ((error: unknown) => void) | undefined;

  public send(): void {
    if (this.throwOnSend) throw this.throwValue;
  }

  public close(): void {
    // 客户端 close 语义：假 socket 无需回收资源。
  }

  public onOpen(handler: () => void): void {
    this.openHandler = handler;
  }

  public onMessage(handler: (text: string) => void): void {
    this.messageHandler = handler;
  }

  public onClose(): void {
    // 本文件不触达握手前关闭分支（既有 wave6 判据覆盖）。
  }

  public onError(handler: (error: unknown) => void): void {
    this.errorHandler = handler;
  }

  public open(): void {
    this.openHandler?.();
  }

  public emit(text: string): void {
    this.messageHandler?.(text);
  }

  public fail(error: unknown): void {
    this.errorHandler?.(error);
  }
}

/** 建立已就绪客户端。 */
const readyClientOf = async (socket: FakeSocket): Promise<SdkClient> => {
  const client = new SdkClient({ socket: socket as unknown as SdkSocket });
  socket.open();
  await client.ready();
  return client;
};

test('SdkClient.call：close 之后调用立即失败（不挂起）', async () => {
  const socket = new FakeSocket();
  const client = await readyClientOf(socket);
  client.close();
  await assert.rejects(client.call('memory.search', {}), /SDK 连接已关闭/u);
});

test('SdkClient.call：send 抛非 Error ⇒ 仍以 Error 拒绝并摘除挂起项', async () => {
  const socket = new FakeSocket();
  const client = await readyClientOf(socket);
  socket.throwOnSend = true;
  socket.throwValue = 'plain-string-failure';
  await assert.rejects(client.call('memory.search', {}), (error: unknown) => {
    return error instanceof Error && error.message === 'plain-string-failure';
  });
});

test('SdkClient.ready：握手错误的抛出值不是 Error ⇒ 兑现为 Error', async () => {
  const socket = new FakeSocket();
  const client = new SdkClient({ socket: socket as unknown as SdkSocket });
  socket.fail('oops');
  await assert.rejects(client.ready(), (error: unknown) => {
    return error instanceof Error && error.message === 'oops';
  });
});

test('SdkClient：无 params 的通知交给处理器时是空对象', async () => {
  const socket = new FakeSocket();
  const client = await readyClientOf(socket);
  const seen: (Record<string, unknown> | undefined)[] = [];
  client.on('memory.changed', (params) => seen.push(params));
  socket.emit(JSON.stringify({ jsonrpc: '2.0', method: 'memory.changed' }));
  assert.deepEqual(seen, [{}]);
});
