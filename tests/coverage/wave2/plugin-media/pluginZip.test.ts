/**
 * Wave2 / plugin：`Zip`（store 方法）的编解码与畸形包 fail-closed。
 *
 * 判据口径：纯内存 Buffer + 定点篡改（EOCD/中央目录/本地头偏移）；
 * 不写磁盘、不引压缩库。畸形包必须给可行动错误而不是裸 RangeError。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Zip } from '../../../../src/kernel/plugin/zip.ts';

const EOCD_SIGNATURE = 0x06054b50;

const eocdOffset = (buffer: Buffer): number => {
  for (let index = buffer.length - 22; index >= 0; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD_SIGNATURE) {
      return index;
    }
  }
  throw new Error('EOCD not found');
};

const sample = (): Buffer =>
  Zip.zipStore([
    { name: 'plugin.json', data: Buffer.from('{"name":"p"}', 'utf8') },
    { name: 'src/index.js', data: Buffer.from('export default {}', 'utf8') },
    { name: 'empty.txt', data: Buffer.alloc(0) },
  ]);

const corrupted = (): Buffer => Buffer.from(sample());

test('crc32：IEEE 校验向量（"123456789" ⇒ 0xCBF43926）', () => {
  assert.equal(Zip.crc32(Buffer.from('123456789', 'ascii')), 0xcbf43926);
  assert.equal(Zip.crc32(Buffer.alloc(0)), 0);
});

test('zipStore/unzip：多条目往返（含空数据与 UTF-8 文件名）', () => {
  const entries = Zip.unzip(
    Zip.zipStore([
      { name: 'a.txt', data: Buffer.from('A') },
      { name: '目录/b.txt', data: Buffer.from('BC') },
      { name: 'empty', data: Buffer.alloc(0) },
    ]),
  );
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['a.txt', '目录/b.txt', 'empty'],
  );
  assert.equal(entries[0]?.data.toString('utf8'), 'A');
  assert.equal(entries[1]?.data.toString('utf8'), 'BC');
  assert.equal(entries[2]?.data.byteLength, 0);
});

test('zipStore/unzip：空包往返', () => {
  assert.deepEqual(Zip.unzip(Zip.zipStore([])), []);
});

test('unzip：缺 EOCD ⇒ 明确 fail-closed', () => {
  assert.throws(() => Zip.unzip(Buffer.from('not a zip at all')), /不是合法 zip（缺 EOCD 记录）/u);
});

test('unzip：中央目录偏移越界（包被截断/伪造）⇒ 拒绝', () => {
  const buffer = corrupted();
  const eocd = eocdOffset(buffer);
  buffer.writeUInt32LE(buffer.length, eocd + 16);
  assert.throws(() => Zip.unzip(buffer), /zip 中央目录偏移越界（包被截断或伪造）/u);
});

test('unzip：中央目录条目数超过实际 ⇒ 第 2 条越界而不是读越界', () => {
  const buffer = corrupted();
  const eocd = eocdOffset(buffer);
  buffer.writeUInt16LE(4, eocd + 10);
  assert.throws(() => Zip.unzip(buffer), /zip 中央目录条目越界（第 4 条，偏移/u);
});

test('unzip：中央目录签名损坏 ⇒ 拒绝', () => {
  const buffer = corrupted();
  const eocd = eocdOffset(buffer);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  buffer.writeUInt32LE(0xdeadbeef, centralOffset);
  assert.throws(() => Zip.unzip(buffer), /zip 中央目录损坏/u);
});

test('unzip：中央目录名字/扩展字段长度越界 ⇒ 拒绝', () => {
  const buffer = corrupted();
  const eocd = eocdOffset(buffer);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  buffer.writeUInt16LE(0xffff, centralOffset + 30);
  assert.throws(
    () => Zip.unzip(buffer),
    /zip 中央目录条目越界（第 1 条的名字\/扩展字段）/u,
  );
});

test('unzip：本地文件头偏移越界 ⇒ 拒绝', () => {
  const buffer = corrupted();
  const eocd = eocdOffset(buffer);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  buffer.writeUInt32LE(buffer.length, centralOffset + 42);
  assert.throws(() => Zip.unzip(buffer), /zip 本地文件头偏移越界（plugin\.json）/u);
});

test('unzip：条目数据长度越界 ⇒ 拒绝（不返回半截数据）', () => {
  const buffer = corrupted();
  buffer.writeUInt32LE(buffer.length, 18);
  assert.throws(() => Zip.unzip(buffer), /zip 条目数据越界（plugin\.json：期望/u);
});

