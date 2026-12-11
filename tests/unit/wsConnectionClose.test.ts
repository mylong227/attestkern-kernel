/**
 * P1 回归：`fail()` 的带状态码关闭帧不得被背压队列吞掉。
 *
 * 修复前 `fail()` 走 `sendControl → enqueue`：`paused` 时关闭帧只进队列，紧接着
 * `close()` 清空队列并以空缓冲 `end()` ⇒ 对端只看到裸 FIN，拿不到 1002/1007/1009，
 * 只能按「连接异常断开」处理。本判据用「小 highWaterMark + 延迟 _write 回调」的假
 * socket 复现背压，再喂未掩码帧触发 1002，断言对端最终收到 `0x88` + 1002。
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';

import { WsConnection } from '../../src/kernel/transport/wsConnection/wsConnection.ts';

/** 背压假 socket：写回调被扣住（模拟内核缓冲已满），由 `release` 放行。 */
class BackpressureSocket extends Duplex {
  /** 本端已进入 `_write` 的字节（按序）。 */
  public readonly written: Buffer[] = [];
  /** 被扣住的写完成回调（放行后继续处理后续写入）。 */
  private readonly deferred: Array<(error?: Error) => void> = [];

  public constructor() {
    // 8 字节 highWaterMark：任意真实帧的写入都会返回 false（进入背压）。
    super({ highWaterMark: 8 });
  }

  /** @returns 无返回值（无真实读取源）。 */
  public override _read(): void {
    // 无操作。
  }

  /**
   * 扣住写完成回调，制造持续背压。
   * @param chunk 写入的分片。
   * @param _encoding 编码（未使用）。
   * @param callback 完成回调（由 `release` 触发）。
   * @returns 无返回值。
   */
  public override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error) => void,
  ): void {
    this.written.push(Buffer.from(chunk));
    this.deferred.push(callback);
  }

  /** 放行所有被扣住的写完成回调。 */
  public release(): void {
    const pending = this.deferred.splice(0);
    for (const callback of pending) {
      callback();
    }
  }

  /**
   * 已进入 `_write` 的全部字节（拼接）。
   * @returns 拼接缓冲。
   */
  public outbound(): Buffer {
    return Buffer.concat(this.written);
  }
}

/** 等一轮宏任务，让流完成回调与后续写入的调度落地。 */
const tick = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

test('fail() 的关闭帧绕过背压队列：对端必须收到 1002 而不是裸 FIN', async () => {
  const socket = new BackpressureSocket();
  const connection = new WsConnection(socket);
  let closes = 0;
  connection.onClose = () => {
    closes += 1;
  };

  // 64 字节 > highWaterMark ⇒ 首帧写入返回 false，连接进入背压。
  connection.send('x'.repeat(64));
  // 第二次 send 只能入队（证明当前确实处于背压，而不是「碰巧直写成功」）。
  connection.send('queued-behind-backpressure');
  assert.strictEqual(
    socket.written.length,
    1,
    '第二次 send 必须入队（修复前的 fail 关闭帧也是入队，随后被 close 清空）',
  );

  // 未掩码数据帧 ⇒ 协议错误 1002 ⇒ fail() → close()。
  socket.push(Buffer.concat([Buffer.from([0x81, 0x02]), Buffer.from('hi')]));
  await tick();
  assert.strictEqual(closes, 1, '协议错误必须关闭连接');
  assert.strictEqual(socket.written.length, 1, '关闭帧此刻仍在写缓冲里排队（前一笔写未完成）');

  // 放行挂起的写回调，让 close() 的 `end(closeFrame)` 进入 _write。
  socket.release();
  await tick();

  const out = socket.outbound();
  // 首帧 = 2 字节头 + 64 字节载荷 = 66；关闭帧紧随其后。
  assert.ok(out.length >= 68, `必须写出关闭帧（实际 ${String(out.length)} 字节）`);
  assert.strictEqual(out[66], 0x88, '关闭帧 opcode 必须是 0x8 + FIN');
  const payloadLength = (out[67] ?? 0) & 0x7f;
  assert.ok(payloadLength >= 2, '关闭帧必须携带 2 字节状态码');
  assert.strictEqual(out.readUInt16BE(68), 1002, '关闭状态码必须是 1002（protocol error）');
  socket.destroy();
});
