/**
 * 覆盖补测：`src/kernel/media/imageStreamSplitter.ts`。
 *
 * 既有用例没覆盖切分器的失败面；本文件逐条钉住：
 * - PNG：块长度推进到 IEND、垃圾字节对齐到签名、长度越界 / 块头不足 / 无签名三类不可解析尾部；
 * - JPEG：段长度推进、非 FF 字节前进、FF 填充、熵数据里的 FF00 与 FFD0–FFD7、段尾截断、
 *   零长度段、无 SOI；
 * - 多帧吞吐上限（MAX_FRAMES）与「垃圾字节不得拼进交付帧」。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ImageStreamSplitter } from '../../../../src/kernel/media/imageStreamSplitter.ts';

/** PNG 签名。 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 拼一个 PNG 块（length + type + data + 4 字节 CRC 占位）。 */
const pngChunk = (type: string, data: readonly number[]): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, Buffer.from(data), Buffer.alloc(4)]);
};

/** 造一张最小完整 PNG（签名 + IHDR + IEND）。 */
const pngFrame = (): Buffer =>
  Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
    pngChunk('IDAT', [1, 2, 3]),
    pngChunk('IEND', []),
  ]);

/**
 * 造一张最小可切分 JPEG。
 * @param entropy 熵数据（SOS 之后、EOI 之前）。
 * @param headerPrefix 段区（默认一个 APP0 + SOS，均为带长度段）。
 */
const jpegFrame = (
  entropy: readonly number[] = [0x11, 0x22],
  headerPrefix: readonly number[] = [0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06],
): Buffer => Buffer.from([0xff, 0xd8, ...headerPrefix, ...entropy, 0xff, 0xd9]);

test('PNG：两张首尾相接 + 帧间垃圾 ⇒ 两帧，且交付帧从签名起切', () => {
  const first = pngFrame();
  const second = pngFrame();
  const stream = Buffer.concat([Buffer.from('garbage'), first, Buffer.from([0x00, 0x01, 0x02]), second]);
  const frames = ImageStreamSplitter.split(stream, 'png');
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], first);
  assert.deepEqual(frames[1], second);
  assert.ok(frames[0]?.subarray(0, 8).equals(PNG_SIGNATURE), '首帧必须以签名开头（垃圾字节不得拼进交付流）');
});

test('PNG：块长度越界（IEND 之前截断）⇒ 整段不可解析，返回空', () => {
  const truncated = Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', [0, 0, 0, 1])]).subarray(0, 24);
  assert.deepEqual(ImageStreamSplitter.split(truncated, 'png'), []);
});

test('PNG：块声明的长度远超剩余字节（end > length 判定）⇒ 返回空', () => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(0xffff, 0);
  head.write('IDAT', 4, 'ascii');
  const stream = Buffer.concat([PNG_SIGNATURE, head, Buffer.from([1, 2, 3]), Buffer.alloc(4)]);
  assert.deepEqual(ImageStreamSplitter.split(stream, 'png'), []);
});

test('PNG：签名之后连块头都不足 12 字节 ⇒ 返回空', () => {
  const stream = Buffer.concat([PNG_SIGNATURE, Buffer.from([0, 0, 0, 1])]);
  assert.deepEqual(ImageStreamSplitter.split(stream, 'png'), []);
});

test('PNG：流里没有签名 ⇒ 返回空', () => {
  assert.deepEqual(ImageStreamSplitter.split(Buffer.from('no-png-here'), 'png'), []);
});

test('JPEG：两张首尾相接 + 帧间垃圾 ⇒ 两帧从 FFD8 起切', () => {
  const first = jpegFrame();
  const second = jpegFrame([0x33]);
  const frames = ImageStreamSplitter.split(
    Buffer.concat([Buffer.from([0x99, 0x99]), first, Buffer.from([0x77]), second]),
    'jpeg',
  );
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], first);
  assert.deepEqual(frames[1], second);
  assert.equal(frames[0]?.[0], 0xff);
  assert.equal(frames[0]?.[1], 0xd8);
});

test('JPEG：熵数据里的 FF00 填充与 FFD0–FFD7 重启标记不算段边界', () => {
  const entropy = [0x01, 0xff, 0x00, 0x02, 0xff, 0xd0, 0x03, 0xff, 0xd7, 0x04];
  const frame = jpegFrame(entropy);
  const frames = ImageStreamSplitter.split(Buffer.concat([frame, frame]), 'jpeg');
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], frame);
  assert.deepEqual(frames[1], frame);
});

test('JPEG：熵数据里的 FF FF 填充字节按 1 字节前进（不误判段边界）', () => {
  const entropy = [0x01, 0xff, 0xff];
  const frame = jpegFrame(entropy);
  const frames = ImageStreamSplitter.split(frame, 'jpeg');
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], frame);
});

test('JPEG：段区里的 FF 填充字节与非 FF 字节都要能走过', () => {
  // 段区：FF FF（填充）→ FF E0 段 → 裸 0x00（非 FF）→ FF D9 收尾。
  const frame = Buffer.from([
    0xff, 0xd8,
    0xff, 0xff,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0x00,
    0xff, 0xd9,
  ]);
  const frames = ImageStreamSplitter.split(frame, 'jpeg');
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], frame);
});

test('JPEG：熵数据外的重启标记按 2 字节跳过（不当作长度段）', () => {
  const frame = Buffer.from([0xff, 0xd8, 0xff, 0xd3, 0xff, 0xd9]);
  const frames = ImageStreamSplitter.split(frame, 'jpeg');
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], frame);
});

test('JPEG：段长度字段不足 2 ⇒ 不可解析，返回空', () => {
  const stream = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0xff, 0xd9]);
  assert.deepEqual(ImageStreamSplitter.split(stream, 'jpeg'), []);
});

test('JPEG：标记之后不足 4 字节（长度字段残缺）⇒ 返回空', () => {
  const stream = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
  assert.deepEqual(ImageStreamSplitter.split(stream, 'jpeg'), []);
});

test('JPEG：SOS 之后熵数据未等到 EOI 就结束 ⇒ 该帧不可解析，返回空', () => {
  const stream = Buffer.concat([jpegFrame([0x11, 0x22]).subarray(0, 20)]);
  assert.deepEqual(ImageStreamSplitter.split(stream, 'jpeg'), []);
});

test('JPEG：流里没有 SOI ⇒ 返回空', () => {
  assert.deepEqual(ImageStreamSplitter.split(Buffer.from([0x00, 0x01, 0x02, 0x03]), 'jpeg'), []);
});

test('两格式：空流 ⇒ 空数组', () => {
  assert.deepEqual(ImageStreamSplitter.split(Buffer.alloc(0), 'png'), []);
  assert.deepEqual(ImageStreamSplitter.split(Buffer.alloc(0), 'jpeg'), []);
});

test('帧数上限：超过 4096 张只交付 4096 帧（防御病态输入）', () => {
  const frame = pngFrame();
  const stream = Buffer.concat(Array.from({ length: 4_100 }, () => frame));
  const frames = ImageStreamSplitter.split(stream, 'png');
  assert.equal(frames.length, 4_096);
});
