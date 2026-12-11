/**
 * 覆盖补测：`src/kernel/media/gifFrameCompositor.ts`（GIF 画布叠加语义）。
 *
 * 覆盖点：构造尺寸非法、处置方式 2（清空）/ 3（还原点，含无还原点）、透明索引挖洞、
 * 隔行四遍重排、帧矩形越界裁剪（右边界 / 下边界 / 起点已在屏外）、快照为副本。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MediaFormatError } from '../../../../src/contracts/errors/mediaFormatError.ts';
import { GifColorTable } from '../../../../src/kernel/media/gifColorTable.ts';
import { GifFrameCompositor } from '../../../../src/kernel/media/gifFrameCompositor.ts';
import { GifLimits } from '../../../../src/kernel/media/gifLimits.ts';
import type { GifImageSpec } from '../../../../src/kernel/media/gifTypes/gifImageSpec.ts';

/** 红 / 绿 / 蓝 / 白 四色表。 */
const TABLE = new GifColorTable(
  Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]),
  4,
);

/** 构造一帧描述（缺省字段取中性值）。 */
const specOf = (overrides: Partial<GifImageSpec> & Pick<GifImageSpec, 'width' | 'height'>): GifImageSpec => ({
  left: 0,
  top: 0,
  interlaced: false,
  localColorTable: undefined,
  transparentIndex: undefined,
  disposal: 0,
  delayMs: 100,
  minCodeSize: 2,
  data: Buffer.alloc(0),
  ...overrides,
});

/** 取像素。 */
const pixel = (rgba: Uint8Array, width: number, x: number, y: number): readonly number[] => {
  const offset = (y * width + x) * 4;
  return [rgba[offset] ?? -1, rgba[offset + 1] ?? -1, rgba[offset + 2] ?? -1, rgba[offset + 3] ?? -1];
};

test('构造：零尺寸 / 超上限画布直接抛 MediaFormatError', () => {
  assert.throws(() => new GifFrameCompositor(0, 1), MediaFormatError);
  assert.throws(() => new GifFrameCompositor(1, 0), MediaFormatError);
  assert.throws(
    () => new GifFrameCompositor(65535, 65535),
    (error: unknown) =>
      error instanceof MediaFormatError &&
      error.message.includes(String(GifLimits.MAX_CANVAS_PIXELS)),
  );
});

test('draw：帧叠加到画布，快照是独立副本', () => {
  const compositor = new GifFrameCompositor(2, 1);
  compositor.draw(specOf({ width: 2, height: 1 }), TABLE, Uint8Array.from([1, 2]));
  const snapshot = compositor.snapshot();
  assert.deepEqual(pixel(snapshot, 2, 0, 0), [0, 255, 0, 255]);
  assert.deepEqual(pixel(snapshot, 2, 1, 0), [0, 0, 255, 255]);
  snapshot[0] = 7;
  assert.equal(compositor.snapshot()[0], 0, '快照修改不得反写画布');
});

test('applyDisposal：2 清空为透明，3 还原到还原点，0/1 保留', () => {
  const compositor = new GifFrameCompositor(1, 1);
  compositor.draw(specOf({ width: 1, height: 1 }), TABLE, Uint8Array.from([0]));
  compositor.captureRestorePoint();
  compositor.draw(specOf({ width: 1, height: 1 }), TABLE, Uint8Array.from([1]));
  assert.deepEqual(pixel(compositor.snapshot(), 1, 0, 0), [0, 255, 0, 255]);

  compositor.applyDisposal(3);
  assert.deepEqual(pixel(compositor.snapshot(), 1, 0, 0), [255, 0, 0, 255]);

  compositor.applyDisposal(2);
  assert.deepEqual(pixel(compositor.snapshot(), 1, 0, 0), [0, 0, 0, 0]);

  compositor.draw(specOf({ width: 1, height: 1 }), TABLE, Uint8Array.from([2]));
  compositor.applyDisposal(0);
  compositor.applyDisposal(1);
  assert.deepEqual(pixel(compositor.snapshot(), 1, 0, 0), [0, 0, 255, 255]);
});

test('applyDisposal：处置方式 3 但从未记录还原点时保持画布', () => {
  const compositor = new GifFrameCompositor(1, 1);
  compositor.draw(specOf({ width: 1, height: 1 }), TABLE, Uint8Array.from([3]));
  compositor.applyDisposal(3);
  assert.deepEqual(pixel(compositor.snapshot(), 1, 0, 0), [255, 255, 255, 255]);
});

test('draw：透明索引不画（保留下层内容），非透明索引正常覆盖', () => {
  const compositor = new GifFrameCompositor(2, 1);
  compositor.draw(specOf({ width: 2, height: 1 }), TABLE, Uint8Array.from([0, 0]));
  compositor.draw(
    specOf({ width: 2, height: 1, transparentIndex: 1 }),
    TABLE,
    Uint8Array.from([1, 2]),
  );
  assert.deepEqual(pixel(compositor.snapshot(), 2, 0, 0), [255, 0, 0, 255], '透明像素保留旧值');
  assert.deepEqual(pixel(compositor.snapshot(), 2, 1, 0), [0, 0, 255, 255], '非透明像素覆盖');
});

test('draw：帧矩形超出右边界 / 下边界 / 起点在屏外时裁剪而不报错', () => {
  const right = new GifFrameCompositor(2, 1);
  right.draw(specOf({ width: 3, height: 1 }), TABLE, Uint8Array.from([1, 2, 3]));
  assert.deepEqual(pixel(right.snapshot(), 2, 1, 0), [0, 0, 255, 255]);

  const below = new GifFrameCompositor(2, 1);
  below.draw(specOf({ width: 2, height: 2, top: 1 }), TABLE, Uint8Array.from([0, 1, 2, 3]));
  assert.deepEqual(pixel(below.snapshot(), 2, 0, 0), [0, 0, 0, 0], '下边界外的行全部跳过');

  const outside = new GifFrameCompositor(2, 1);
  outside.draw(specOf({ width: 1, height: 1, left: 2 }), TABLE, Uint8Array.from([0]));
  assert.deepEqual(pixel(outside.snapshot(), 2, 0, 0), [0, 0, 0, 0], '起点已在屏右外 ⇒ 不画');
});

test('draw：隔行帧按四遍行序重排（1×4 的画布行序 0,2,1,3）', () => {
  const compositor = new GifFrameCompositor(1, 4);
  compositor.draw(
    specOf({ width: 1, height: 4, interlaced: true }),
    TABLE,
    Uint8Array.from([0, 1, 2, 3]),
  );
  const rgba = compositor.snapshot();
  assert.deepEqual(pixel(rgba, 1, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(pixel(rgba, 1, 0, 1), [0, 0, 255, 255]);
  assert.deepEqual(pixel(rgba, 1, 0, 2), [0, 255, 0, 255]);
  assert.deepEqual(pixel(rgba, 1, 0, 3), [255, 255, 255, 255]);
});

test('draw：索引缓冲短于帧尺寸时缺省索引按 0 处理', () => {
  const compositor = new GifFrameCompositor(2, 1);
  compositor.draw(specOf({ width: 2, height: 1 }), TABLE, Uint8Array.from([1]));
  assert.deepEqual(pixel(compositor.snapshot(), 2, 0, 0), [0, 255, 0, 255]);
  assert.deepEqual(pixel(compositor.snapshot(), 2, 1, 0), [255, 0, 0, 255]);
});

test('draw：索引超出调色板按黑色处理', () => {
  const compositor = new GifFrameCompositor(1, 1);
  compositor.draw(specOf({ width: 1, height: 1 }), TABLE, Uint8Array.from([9]));
  assert.deepEqual(pixel(compositor.snapshot(), 1, 0, 0), [0, 0, 0, 255]);
});
