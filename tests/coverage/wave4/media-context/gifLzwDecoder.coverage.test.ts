/**
 * 覆盖补测：`src/kernel/media/gifLzwDecoder.ts`（GIF LZW 变长码解码）。
 *
 * 覆盖点：正常字面码流、清空码复位、码长增长至 12 位、码表达上限后停止扩表、
 * KwKwK 特例（含输出缓冲不足）、非法码 / 截断码流的 `complete:false` 语义、
 * 最小码长与期望像素数非法时的抛错。
 *
 * 全部码流由 `GifLiteralEncoder` 在内存里按 GIF 规则生成——不依赖任何真实媒体文件。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MediaFormatError } from '../../../../src/contracts/errors/mediaFormatError.ts';
import { GifLimitExceededError } from '../../../../src/kernel/media/gifDecoder/gifLimitExceededError.ts';
import { GifLimits } from '../../../../src/kernel/media/gifLimits.ts';
import { GifLzwDecoder } from '../../../../src/kernel/media/gifLzwDecoder.ts';
import { GifLiteralEncoder } from './gifBytes.ts';

/** 按「码值 + 宽度」拼一段码流（覆盖特例码）。 */
const codesOf = (
  minCodeSize: number,
  codes: readonly (readonly [number, number])[],
): Buffer =>
  GifLiteralEncoder.encodeCodes(
    minCodeSize,
    codes.map(([value, width]) => ({ value, width })),
  );

test('decode：字面码流逐像素还原且 complete=true', () => {
  const indices = [0, 1, 2, 3, 2, 1, 0, 0, 3, 1];
  const result = GifLzwDecoder.decode(new GifLiteralEncoder(2).encode(indices), 2, indices.length);
  assert.deepEqual([...result.indices], indices);
  assert.equal(result.complete, true);
});

test('decode：跨码长边界（3 位 → 4 位 → …）仍逐像素一致', () => {
  const indices = Array.from({ length: 40 }, (_, index) => index % 4);
  const result = GifLzwDecoder.decode(new GifLiteralEncoder(2).encode(indices), 2, indices.length);
  assert.deepEqual([...result.indices], indices);
  assert.equal(result.complete, true);
});

test('decode：码表达到 4096 上限后停止扩表，长流仍可解完', () => {
  const indices = Array.from({ length: 5000 }, (_, index) => index % 4);
  const result = GifLzwDecoder.decode(new GifLiteralEncoder(2).encode(indices), 2, indices.length);
  assert.equal(result.complete, true);
  assert.deepEqual([...result.indices.slice(-4)], [0, 1, 2, 3]);
});

test('decode：清空码中途复位码表（前一串已丢弃，后续码按新表解）', () => {
  const stream = codesOf(2, [
    [4, 3],
    [0, 3],
    [4, 3],
    [1, 3],
    [5, 3],
  ]);
  const result = GifLzwDecoder.decode(stream, 2, 2);
  assert.deepEqual([...result.indices], [0, 1]);
  assert.equal(result.complete, true);
});

test('decode：KwKwK 特例（码 == 下一个待分配码）输出「上一串 + 首字节」', () => {
  // clear, 0（1 像素）, 6（KwKwK：输出 0,0）, end —— 共 3 像素。
  const stream = codesOf(2, [
    [4, 3],
    [0, 3],
    [6, 3],
    [5, 3],
  ]);
  const result = GifLzwDecoder.decode(stream, 2, 3);
  assert.equal(result.complete, true);
  assert.deepEqual([...result.indices], [0, 0, 0]);
});

test('decode：KwKwK 输出超过期望像素数 ⇒ 判不完整（不越界写）', () => {
  const stream = codesOf(2, [
    [4, 3],
    [0, 3],
    [6, 3],
    [5, 3],
  ]);
  const result = GifLzwDecoder.decode(stream, 2, 2);
  assert.equal(result.complete, false);
  assert.deepEqual([...result.indices], [0, 0]);
});

test('decode：码值大于 nextCode 判损坏（finish(false)）', () => {
  const stream = codesOf(2, [
    [4, 3],
    [7, 3],
  ]);
  const result = GifLzwDecoder.decode(stream, 2, 1);
  assert.equal(result.complete, false);
});

test('decode：清空码之后直接出现 nextCode 且没有上一串 ⇒ 判损坏', () => {
  const stream = codesOf(2, [
    [4, 3],
    [6, 3],
  ]);
  const result = GifLzwDecoder.decode(stream, 2, 1);
  assert.equal(result.complete, false);
});

test('decode：字面码输出超出期望像素数 ⇒ emitChain 拒绝并判不完整', () => {
  const stream = new GifLiteralEncoder(2).encode([0, 1]);
  const result = GifLzwDecoder.decode(stream, 2, 1);
  assert.equal(result.complete, false);
  assert.deepEqual([...result.indices], [0]);
});

test('decode：码流提前结束（无结束码）⇒ complete=false，已解像素保留', () => {
  const full = new GifLiteralEncoder(2).encode([0, 1, 2]);
  const truncated = full.subarray(0, full.length - 1);
  const result = GifLzwDecoder.decode(truncated, 2, 3);
  assert.equal(result.complete, false);
  assert.equal(result.indices.length, 3);
});

test('decode：最小码长超出 2–11 抛 MediaFormatError', () => {
  assert.throws(
    () => GifLzwDecoder.decode(Buffer.alloc(0), 1, 1),
    (error: unknown) =>
      error instanceof MediaFormatError && /最小码长非法/u.test(error.message),
  );
  assert.throws(() => GifLzwDecoder.decode(Buffer.alloc(0), 12, 1), MediaFormatError);
});

test('decode：期望像素数负数 / 超过帧上限抛错（上限类是 MediaFormatError 子类）', () => {
  assert.throws(() => GifLzwDecoder.decode(Buffer.alloc(0), 2, -1), MediaFormatError);
  assert.throws(
    () => GifLzwDecoder.decode(Buffer.alloc(0), 2, GifLimits.MAX_FRAME_PIXELS + 1),
    (error: unknown) =>
      error instanceof MediaFormatError &&
      error.message.includes(String(GifLimits.MAX_FRAME_PIXELS)),
  );
  assert.equal(GifLimitExceededError.prototype instanceof MediaFormatError, true);
});
