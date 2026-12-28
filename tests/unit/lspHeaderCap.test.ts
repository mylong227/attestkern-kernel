/**
 * P2 回归：LSP stdio 分帧的**头窗口**上限。
 *
 * `Content-Length` 的上限只在找到 `\r\n\r\n` 之后才生效；对端可以只发头、不发空行，
 * 让 `Buffer.concat` 的缓冲在「等空行」阶段无界增长（与帧长上限同一条内存耗尽路径）。
 * 本判据喂入超过 `MAX_HEADER_BYTES` 且**永不含空行**的字节，断言：
 * 2. 同一连接随后可以解码正常响应；
 * 2. 缓冲被清空（不再增长）；
 * 3. 同类上限（声明帧长）走同一错误面；正常帧不受影响。
 * 在子进程边界使用内存流，所有帧只经过公开连接入口。
 */

import { onTestFinished, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { LspJsonRpcConnection } from '../../src/kernel/adapters/lsp/lspJsonRpcConnection.ts';
import { LspFramingError } from '../../src/kernel/adapters/lsp/lspFramingError.ts';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));

class LspConnectionFixture {
  private readonly output = new PassThrough();
  private readonly connection = new LspJsonRpcConnection({ command: 'node', args: [] });

  public constructor() {
    const stdin = new PassThrough();
    spawn.mockReturnValueOnce(Object.assign(new EventEmitter(), {
      stdin, stdout: this.output, kill: () => { stdin.destroy(); this.output.destroy(); },
    }));
    this.connection.start();
    onTestFinished(() => this.connection.forceClose());
  }

  public request(method: string, params: unknown): Promise<unknown> {
    return this.connection.request(method, params);
  }

  public feed(bytes: Buffer): void {
    this.output.write(bytes);
  }

  public async expectNextResponse(): Promise<void> {
    const next = this.request('echo', {});
    const body = '{"jsonrpc":"2.0","id":2,"result":"next"}';
    this.feed(Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`));
    assert.equal(await next, 'next');
  }
}

test('头窗口超过 MAX_HEADER_BYTES：在途请求以结构化错误 reject 且后续帧正常', async () => {
  const fixture = new LspConnectionFixture();
  const pending = fixture.request('initialize', {});
  // 64 KiB 的头行 + 无空行：旧实现会一直 concat 下去（这里必然超过上限）。
  const padding = 'a'.repeat(LspJsonRpcConnection.MAX_HEADER_BYTES);
  fixture.feed(Buffer.from(`Content-Length: 1\r\nX-Padding: ${padding}`, 'utf8'));

  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof LspFramingError, '必须 reject 结构化分帧错误');
    assert.strictEqual(error.code, 'header-too-large');
    assert.strictEqual(error.limitBytes, LspJsonRpcConnection.MAX_HEADER_BYTES);
    return true;
  });
  await fixture.expectNextResponse();
});

test('声明帧长超限走同一错误面（frame-too-large）', async () => {
  const fixture = new LspConnectionFixture();
  const pending = fixture.request('initialize', {});
  fixture.feed(
    Buffer.from(`Content-Length: ${String(LspJsonRpcConnection.MAX_FRAME_BYTES + 1)}\r\n\r\n`),
  );

  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof LspFramingError);
    assert.strictEqual(error.code, 'frame-too-large');
    assert.strictEqual(error.limitBytes, LspJsonRpcConnection.MAX_FRAME_BYTES);
    return true;
  });
  await fixture.expectNextResponse();
});

test('正对照：头窗口上限不误伤正常帧（Content-Length + 空行 + 合法响应）', async () => {
  const fixture = new LspConnectionFixture();
  const pending = fixture.request('initialize', {});
  const body = '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}';
  fixture.feed(Buffer.from(`Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`));

  assert.deepStrictEqual(await pending, { ok: true }, '正常响应仍必须正确唤醒在途请求');
  await fixture.expectNextResponse();
});
