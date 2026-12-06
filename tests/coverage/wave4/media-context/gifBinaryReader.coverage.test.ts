/**
 * 覆盖补测：`src/kernel/media/gifBinaryReader.ts`（GIF 字节游标）。
 *
 * 覆盖点：定长读 / 小端读 / 字符串 / 字节块（副本语义）、数据子块拼接（空 / 单块 / 多块）、
 * 子块链跳过、越界与负长度统一转成带偏移的 `MediaFormatError`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MediaFormatError } from '../../../../src/contracts/errors/mediaFormatError.ts';
import { GifBinaryReader } from '../../../../src/kernel/media/gifBinaryReader.ts';

test('定长读取：u8 / u16le / ascii / 字节块 / 跳过，游标与剩余量同步推进', () => {
  const reader = new GifBinaryReader(
    Buffer.from([0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x01, 0x02, 0x03, 0x04]),
  );
  assert.equal(reader.remaining, 10);
  assert.equal(reader.readUInt8(), 0x41);
  assert.equal(reader.position, 1);
  assert.equal(reader.readUInt16LE(), 0x4342);
  assert.equal(reader.position, 3);
  assert.equal(reader.readString(3), 'DEF');
  assert.equal(reader.position, 6);
  assert.deepEqual([...reader.readBytes(2)], [0x01, 0x02]);
  reader.skip(2);
  assert.equal(reader.remaining, 0);
  assert.equal(reader.position, 10);
});

test('readBytes 返回副本：修改原缓冲不影响已读字节块', () => {
  const source = Buffer.from([1, 2, 3]);
  const reader = new GifBinaryReader(source);
  const taken = reader.readBytes(3);
  source[0] = 99;
  assert.equal(taken[0], 1);
});

test('readSubBlocks：空链返回空缓冲', () => {
  const reader = new GifBinaryReader(Buffer.from([0x00]));
  assert.equal(reader.readSubBlocks().length, 0);
});

test('readSubBlocks：单子块直接返回该块，多子块按序拼接', () => {
  const single = new GifBinaryReader(Buffer.from([0x02, 0xaa, 0xbb, 0x00]));
  assert.deepEqual([...single.readSubBlocks()], [0xaa, 0xbb]);

  const multi = new GifBinaryReader(
    Buffer.from([0x02, 0xaa, 0xbb, 0x01, 0xcc, 0x00]),
  );
  assert.deepEqual([...multi.readSubBlocks()], [0xaa, 0xbb, 0xcc]);
});

test('skipSubBlocks：跳过任意长度子块链直至终止块', () => {
  const reader = new GifBinaryReader(
    Buffer.from([0x02, 0xaa, 0xbb, 0x01, 0xcc, 0x00, 0x7f]),
  );
  reader.skipSubBlocks();
  assert.equal(reader.readUInt8(), 0x7f);
});

test('负长度 / 越界读取：统一抛 MediaFormatError 并带偏移', () => {
  const reader = new GifBinaryReader(Buffer.from([0x01, 0x02]));
  assert.throws(
    () => reader.skip(-1),
    (error: unknown) =>
      error instanceof MediaFormatError &&
      error.offset === 0 &&
      /GIF 数据在偏移 0 处截断/u.test(error.message),
  );
  assert.equal(reader.readUInt16LE(), 0x0201);
  assert.throws(() => reader.readUInt16LE(), MediaFormatError);
  assert.throws(() => reader.readString(1), MediaFormatError);
  assert.throws(() => reader.readBytes(1), MediaFormatError);
  assert.throws(
    () => reader.readUInt8(),
    (error: unknown) => error instanceof MediaFormatError && error.offset === 2,
  );
});

test('readSubBlocks：子块长度越界同样抛带偏移的错误', () => {
  const reader = new GifBinaryReader(Buffer.from([0x05, 0xaa]));
  assert.throws(
    () => reader.readSubBlocks(),
    (error: unknown) => error instanceof MediaFormatError && error.offset === 1,
  );
});
