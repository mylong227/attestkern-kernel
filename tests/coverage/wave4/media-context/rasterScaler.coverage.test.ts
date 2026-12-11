/**
 * 覆盖补测：`src/kernel/media/rasterScaler.ts`（RGBA 盒式缩放）。
 *
 * 覆盖点：长边收缩阈值（含 maxDimension<1 与不需缩放的原样返回）、等尺寸返回同一对象、
 * 面积平均（整数 / 非整数比例）、放大退化为最近邻、零尺寸源（平均计数为 0 的除零保护）、
 * 源缓冲短于声明尺寸时的越界回落。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RasterScaler } from '../../../../src/kernel/media/rasterScaler.ts';
import type { RasterImage } from '../../../../src/kernel/media/rasterTypes/rasterImage.ts';

/** 全像素同色的栅格。 */
const solid = (width: number, height: number, rgba: readonly number[]): RasterImage => {
  const buffer = new Uint8Array(width * height * 4);
  for (let offset = 0; offset < buffer.length; offset += 4) {
    buffer[offset] = rgba[0] ?? 0;
    buffer[offset + 1] = rgba[1] ?? 0;
    buffer[offset + 2] = rgba[2] ?? 0;
    buffer[offset + 3] = rgba[3] ?? 0;
  }
  return { rgba: buffer, width, height };
};

/** 取像素。 */
const pixel = (raster: RasterImage, x: number, y: number): readonly number[] => {
  const offset = (y * raster.width + x) * 4;
  return [
    raster.rgba[offset] ?? -1,
    raster.rgba[offset + 1] ?? -1,
    raster.rgba[offset + 2] ?? -1,
    raster.rgba[offset + 3] ?? -1,
  ];
};

test('fit：长边不超过上限（及上限 < 1）时原样返回同一对象', () => {
  const source = solid(4, 2, [1, 2, 3, 4]);
  assert.strictEqual(RasterScaler.fit(source, 4), source);
  assert.strictEqual(RasterScaler.fit(source, 0), source);
  assert.strictEqual(RasterScaler.fit(source, -3), source);
});

test('fit：按长边比例收缩（宽图 / 高图各一例）', () => {
  const wide = RasterScaler.fit(solid(8, 4, [10, 20, 30, 40]), 4);
  assert.deepEqual([wide.width, wide.height], [4, 2]);
  assert.deepEqual(pixel(wide, 0, 0), [10, 20, 30, 40]);

  const tall = RasterScaler.fit(solid(4, 8, [10, 20, 30, 40]), 4);
  assert.deepEqual([tall.width, tall.height], [2, 4]);
});

test('resize：目标尺寸与源相同 ⇒ 返回同一对象（不复制）', () => {
  const source = solid(3, 2, [9, 8, 7, 6]);
  assert.strictEqual(RasterScaler.resize(source, 3, 2), source);
});

test('resize：缩小走面积平均（2×2 → 1×1 四像素均值）', () => {
  const source: RasterImage = {
    width: 2,
    height: 2,
    rgba: Uint8Array.from([
      10, 20, 30, 40,
      30, 40, 50, 60,
      50, 60, 70, 80,
      70, 80, 90, 100,
    ]),
  };
  const scaled = RasterScaler.resize(source, 1, 1);
  assert.deepEqual([scaled.width, scaled.height], [1, 1]);
  assert.deepEqual(pixel(scaled, 0, 0), [40, 50, 60, 70]);
});

test('resize：非整数比例按源区间平均（3×1 → 2×1）', () => {
  const source: RasterImage = {
    width: 3,
    height: 1,
    rgba: Uint8Array.from([0, 0, 0, 255, 100, 100, 100, 255, 200, 200, 200, 255]),
  };
  const scaled = RasterScaler.resize(source, 2, 1);
  assert.deepEqual(pixel(scaled, 0, 0), [0, 0, 0, 255]);
  assert.deepEqual(pixel(scaled, 1, 0), [150, 150, 150, 255]);
});

test('resize：放大退化为最近邻拷贝（1×1 → 2×2）', () => {
  const scaled = RasterScaler.resize(solid(1, 1, [11, 22, 33, 44]), 2, 2);
  assert.deepEqual(pixel(scaled, 0, 0), [11, 22, 33, 44]);
  assert.deepEqual(pixel(scaled, 1, 1), [11, 22, 33, 44]);
});

test('resize：零尺寸源不除零（平均计数为 0 ⇒ 全 0 透明）', () => {
  const scaled = RasterScaler.resize({ width: 0, height: 0, rgba: new Uint8Array(0) }, 1, 1);
  assert.deepEqual([scaled.width, scaled.height], [1, 1]);
  assert.deepEqual(pixel(scaled, 0, 0), [0, 0, 0, 0]);
});

test('resize：源缓冲短于声明尺寸时越界字节按 0 计（不抛、不读未定义）', () => {
  const source: RasterImage = { width: 2, height: 1, rgba: Uint8Array.from([50, 60, 70, 80]) };
  const scaled = RasterScaler.resize(source, 2, 2);
  assert.deepEqual(pixel(scaled, 0, 0), [50, 60, 70, 80]);
  assert.deepEqual(pixel(scaled, 1, 0), [0, 0, 0, 0]);
});
