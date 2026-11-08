/**
 * P2 回归：LSP stdio 分帧的**头窗口**上限。
 *
 * `Content-Length` 的上限只在找到 `\r\n\r\n` 之后才生效；对端可以只发头、不发空行，
 * 让 `Buffer.concat` 的缓冲在「等空行」阶段无界增长（与帧长上限同一条内存耗尽路径）。
 * 本判据喂入超过 `MAX_HEADER_BYTES` 且**永不含空行**的字节，断言：
 * 1. 在途请求以结构化 `LspFramingError`（`code: 'header-too-large'`）立即 reject；
 * 2. 缓冲被清空（不再增长）；
 * 3. 同类上限（声明帧长）走同一错误面；正常帧不受影响。
 *
 * 生产类不为测试开洞，故私有面访问收敛在 `LspConnectionFixture` 一处。
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';

import { LspJsonRpcConnection } from '../../src/kernel/adapters/lsp/lspJsonRpcConnection.ts';
import { LspFramingError } from '../../src/kernel/adapters/lsp/lspFramingError.ts';

/** 连接私有面的窄化视图（仅测试使用）。 */
interface LspConnectionInternals {
  proc: ChildProcess;
  buf: Buffer;
  onData(chunk: Buffer): void;
}

/** 测试夹具：注入假 stdin（不 spawn 真进程），并把私有成员访问收在一处。 */
class LspConnectionFixture {
  /** 被测连接。 */
  public readonly connection = new LspJsonRpcConnection({ command: 'node', args: [] });
  /** 私有面视图。 */
  private readonly internals = this.connection as unknown as LspConnectionInternals;

  public constructor() {
    // 只要 stdin 可写即可登记在途请求；本判据的数据一律从 `feed()` 注入。
    this.internals.proc = {
      stdin: { write: (): boolean => true },
    } as unknown as ChildProcess;
  }

  /**
   * 发一个请求并返回其 Promise。
   * @param method JSON-RPC 方法名。
   * @param params 请求参数。
   * @returns 响应 Promise。
   */
  public request(method: string, params: unknown): Promise<unknown> {
    return this.connection.request(method, params);
  }

  /**
   * 把「stdout 新到的字节」交给私有分帧入口。
   * @param bytes 原始字节。
   * @returns 无返回值。
   */
  public feed(bytes: Buffer): void {
    this.internals.onData(bytes);
  }

  /** 当前分帧缓冲的字节数（断言「停止增长」用）。 */
  public get bufferBytes(): number {
    return this.internals.buf.length;
  }
}

test('头窗口超过 MAX_HEADER_BYTES：在途请求以结构化错误 reject 且缓冲清零', async () => {
  const fixture = new LspConnectionFixture();
  const pending = fixture.request('initialize', {});
  // 64 KiB 的头行 + 无空行：旧实现会一直 concat 下去（这里必然超过上限）。
  const padding = 'a'.repeat(LspJsonRpcConnection.MAX_HEADER_BYTES);
  fixture.feed(Buffer.from(`Content-Length: 1\r\nX-Padding: ${padding}`, 'utf8'));

  assert.strictEqual(fixture.bufferBytes, 0, '超限后缓冲必须清空（不得继续增长）');
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof LspFramingError, '必须 reject 结构化分帧错误');
    assert.strictEqual(error.code, 'header-too-large');
    assert.strictEqual(error.limitBytes, LspJsonRpcConnection.MAX_HEADER_BYTES);
    return true;
  });
});

test('声明帧长超限走同一错误面（frame-too-large）', async () => {
  const fixture = new LspConnectionFixture();
  const pending = fixture.request('initialize', {});
  fixture.feed(
    Buffer.from(`Content-Length: ${String(LspJsonRpcConnection.MAX_FRAME_BYTES + 1)}\r\n\r\n`),
  );

  assert.strictEqual(fixture.bufferBytes, 0);
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof LspFramingError);
    assert.strictEqual(error.code, 'frame-too-large');
    assert.strictEqual(error.limitBytes, LspJsonRpcConnection.MAX_FRAME_BYTES);
    return true;
  });
});

test('正对照：头窗口上限不误伤正常帧（Content-Length + 空行 + 合法响应）', async () => {
  const fixture = new LspConnectionFixture();
  const pending = fixture.request('initialize', {});
  const body = '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}';
  fixture.feed(Buffer.from(`Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`));

  assert.deepStrictEqual(await pending, { ok: true }, '正常响应仍必须正确唤醒在途请求');
  assert.strictEqual(fixture.bufferBytes, 0, '完整帧消费后缓冲必须清空');
});
