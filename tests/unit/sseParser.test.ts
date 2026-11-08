/**
 * SSE 解析器的协议行为与资源上限（2026-11-08 审计 P2-8 回归）。
 *
 * 覆盖：跨 chunk 分帧、LF/CRLF/CR 三态、多行 data、注释/心跳、跨 chunk 的 UTF-8、
 * 16 MiB 帧上限（块与未完成缓冲两条路径）、`data:` 只剥一个前导空格。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SseParser, sseParser, type SseEvent } from '../../src/kernel/adapters/model/sseParser.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';

const encoder = new TextEncoder();

/** 把字节流按固定大小切块（用于构造「事件/字符跨 chunk」的输入）。 */
const chunksOf = (bytes: Uint8Array, size: number): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += size) {
    out.push(bytes.slice(offset, Math.min(offset + size, bytes.length)));
  }
  return out;
};

/** 用给定字节块构造一个一次性 ReadableStream。 */
const streamOf = (chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start: (controller): void => {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

/** 跑一遍解析器并把事件收成数组。 */
const readAll = async (chunks: readonly Uint8Array[]): Promise<SseEvent[]> => {
  const events: SseEvent[] = [];
  await sseParser.read(streamOf(chunks), (event) => {
    events.push(event);
  });
  return events;
};

/** 断言某次读取因帧超限而失败（不可重试的结构化错误）。 */
const isFrameCapError = (error: unknown): boolean =>
  error instanceof ModelCallError && error.retryable === false && /上限/u.test(error.message);

test('SSE：事件被切成 3 字节小块仍能完整分帧', async () => {
  const bytes = encoder.encode('event: delta\ndata: {"a":1}\n\ndata: [DONE]\n\n');
  const events = await readAll(chunksOf(bytes, 3));
  assert.deepEqual(events, [
    { event: 'delta', data: '{"a":1}' },
    { event: 'message', data: '[DONE]' },
  ]);
});

test('SSE：CRLF 与裸 CR 两种行终止符都认', async () => {
  const crlf = await readAll([encoder.encode('data: a\r\n\r\ndata: b\r\n\r\n')]);
  assert.deepEqual(crlf, [
    { event: 'message', data: 'a' },
    { event: 'message', data: 'b' },
  ]);
  const cr = await readAll([encoder.encode('data: a\r\rdata: b\r\r')]);
  assert.deepEqual(cr, [
    { event: 'message', data: 'a' },
    { event: 'message', data: 'b' },
  ]);
});

test('SSE：同一事件的多行 data 按规范用 \\n 拼接', async () => {
  const events = await readAll([encoder.encode('data: line1\ndata: line2\n\ndata: tail\n\n')]);
  assert.deepEqual(events, [
    { event: 'message', data: 'line1\nline2' },
    { event: 'message', data: 'tail' },
  ]);
});

test('SSE：注释/心跳块被跳过（不产生事件）', async () => {
  const events = await readAll([
    encoder.encode(': keep-alive\n\nevent: ping\ndata: {}\n\n'),
    encoder.encode(': 心跳\n\n'),
  ]);
  assert.deepEqual(events, [{ event: 'ping', data: '{}' }]);
});

test('SSE：UTF-8 多字节字符跨 chunk 边界不被截断', async () => {
  const bytes = encoder.encode('data: 你好\n\n');
  // `data: ` 占 6 字节，'你' 占 3 字节：在第 8 字节切块即把 '你' 劈成两半。
  const events = await readAll([bytes.slice(0, 8), bytes.slice(8)]);
  assert.deepEqual(events, [{ event: 'message', data: '你好' }]);
});

test('SSE：超过 MAX_FRAME_BYTES 的单帧被拒绝（不可重试）', async () => {
  const oversized = `data: ${'x'.repeat(SseParser.MAX_FRAME_BYTES)}\n\n`;
  await assert.rejects(readAll([encoder.encode(oversized)]), isFrameCapError);
});

test('SSE：无空行的未完成缓冲超过 MAX_FRAME_BYTES 被拒绝（不可重试）', async () => {
  const oversized = `data: ${'x'.repeat(SseParser.MAX_FRAME_BYTES)}`;
  await assert.rejects(readAll([encoder.encode(oversized)]), isFrameCapError);
});

test('SSE：data 只剥一个前导空格（其余空格是数据的一部分）', async () => {
  const events = await readAll([
    encoder.encode('data:  two spaces\ndata:no-space\ndata: one\n\n'),
  ]);
  assert.deepEqual(events, [{ event: 'message', data: ' two spaces\nno-space\none' }]);
});
