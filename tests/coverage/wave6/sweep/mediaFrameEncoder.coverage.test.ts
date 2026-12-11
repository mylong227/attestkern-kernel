/**
 * wave6 清扫 · 帧编码器（`media/frameEncoder.ts`）。
 *
 * 覆盖既有判据未走到的「单帧字节预算不可达 ⇒ 逐次缩小直到上限」分支：
 * 每次缩小必须真实发生（`shrunk`），最终返回可行动原因而不是无限循环。
 *
 * 纯内存像素输入，不启动媒体进程、不触网。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { FrameEncoder } from '../../../../src/kernel/media/frameEncoder.ts';
import type { RasterImage } from '../../../../src/kernel/media/rasterTypes/rasterImage.ts';

/** 随机 RGBA 帧（噪声最难压缩，确保超预算）。 */
const noisyRasterOf = (width: number, height: number): RasterImage => {
  const rgba = new Uint8Array(width * height * 4);
  for (let index = 0; index < rgba.length; index += 1) {
    rgba[index] = (index * 37 + 11) % 256;
  }
  return { rgba, width, height };
};

test('FrameEncoder：预算不可达时逐次缩小到最小长边，返回 ok:false 与原因', () => {
  const encoder = new FrameEncoder(400, 10);
  const outcome = encoder.encode(noisyRasterOf(400, 400));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.bytes, undefined);
  assert.equal(outcome.shrunk, true, '缩小过必须如实标记');
  assert.ok(outcome.width >= 96 && outcome.height >= 96, '不会缩到最小长边以下');
  assert.ok(outcome.width < 400, '确实执行了缩小');
  assert.match(outcome.reason ?? '', /超过单帧上限/u);
});
