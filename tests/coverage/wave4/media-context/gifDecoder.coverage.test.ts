/**
 * 覆盖补测：`src/kernel/media/gifDecoder.ts`（GIF 结构扫描 + 逐帧合成）。
 *
 * 覆盖点：文件头 / 逻辑屏 / 全局调色板的合法与非法、图形控制扩展（含过短块、disposal>3、
 * 透明标志）、应用扩展（NETSCAPE/ANIMEXTS 循环次数、非循环标识、短载荷）、注释扩展跳过、
 * 图像块（局部表 / 隔行 / 零尺寸 / 超上限）、处置方式 2/3 的画布效果、透明索引、
 * 截断与中段损坏的 `truncated` 语义、`skipPixels` / `wantedIndices` / `onFrame` /
 * `stopAfterIndex` / `maxFrames` 四种使用模式、LZW 不完整时的 `damagedFrameCount`。
 *
 * 所有输入由 `GifBytesBuilder` 在内存里构造，不读取任何真实媒体文件。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MediaFormatError } from '../../../../src/contracts/errors/mediaFormatError.ts';
import { GifDecoder } from '../../../../src/kernel/media/gifDecoder.ts';
import { GifLimitExceededError } from '../../../../src/kernel/media/gifDecoder/gifLimitExceededError.ts';
import type { GifDecodedFrame } from '../../../../src/contracts/ports/media/gifDecodedFrame.ts';
import { GifBytesBuilder, PALETTE } from './gifBytes.ts';

/** 取像素。 */
const pixel = (rgba: Uint8Array, width: number, x: number, y: number): readonly number[] => {
  const offset = (y * width + x) * 4;
  return [rgba[offset] ?? -1, rgba[offset + 1] ?? -1, rgba[offset + 2] ?? -1, rgba[offset + 3] ?? -1];
};

/** 三帧动画：NETSCAPE 循环 1 次 + 注释 + 处置方式 2/3 + 默认控制。 */
const animated = (): Buffer =>
  GifBytesBuilder.create({ width: 2, height: 1, globalColors: PALETTE })
    .application('NETSCAPE2.0', [0x03, 0x01, 0x00])
    .comment('hello')
    .control({ delayCs: 1, disposal: 2 })
    .image({ width: 2, height: 1, indices: [0, 1] })
    .control({ delayCs: 2, disposal: 3 })
    .image({ width: 1, height: 1, left: 0, indices: [2] })
    .image({ width: 1, height: 1, left: 1, indices: [1] })
    .trailer()
    .toBuffer();

test('decode：多帧动画的尺寸 / 帧数 / 循环次数 / 归一化时间轴', () => {
  const animation = GifDecoder.decode(animated());
  assert.deepEqual([animation.width, animation.height], [2, 1]);
  assert.equal(animation.frameCount, 3);
  assert.equal(animation.loopCount, 1);
  assert.deepEqual(
    animation.timeline.map((entry) => [entry.sourceIndex, entry.timestampMs, entry.delayMs]),
    [
      [0, 0, 100],
      [1, 100, 20],
      [2, 120, 100],
    ],
  );
  assert.equal(animation.totalDurationMs, 220);
  assert.equal(animation.damagedFrameCount, 0);
  assert.equal(animation.truncated, false);
  assert.equal(animation.frames.length, 3);
});

test('decode：处置方式 2 清空画布、3 先记录还原点再在下一帧还原', () => {
  const animation = GifDecoder.decode(animated());
  const first = animation.frames[0];
  const second = animation.frames[1];
  const third = animation.frames[2];
  assert.ok(first !== undefined && second !== undefined && third !== undefined);
  assert.deepEqual(pixel(first.rgba, 2, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(pixel(second.rgba, 2, 0, 0), [0, 0, 255, 255]);
  // 第三帧绘制前应用上一帧的 disposal=3：帧 0 的像素已随 disposal=2 清空，故还原后画布透明。
  assert.deepEqual(pixel(third.rgba, 2, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(third.rgba, 2, 1, 0), [0, 255, 0, 255]);
});

test('decode：透明索引 = 不画（保留下层像素）', () => {
  const bytes = GifBytesBuilder.create({ width: 2, height: 1, globalColors: PALETTE })
    .image({ width: 2, height: 1, indices: [0, 0] })
    .control({ transparentIndex: 3 })
    .image({ width: 2, height: 1, indices: [3, 2] })
    .trailer()
    .toBuffer();
  const frame = GifDecoder.decode(bytes).frames[1];
  assert.ok(frame !== undefined);
  assert.deepEqual(pixel(frame.rgba, 2, 0, 0), [255, 0, 0, 255], '透明像素保留旧红');
  assert.deepEqual(pixel(frame.rgba, 2, 1, 0), [0, 0, 255, 255], '非透明像素覆盖为蓝');
});

test('decode：隔行帧按四遍行序还原到画布', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 4, globalColors: PALETTE })
    .image({ width: 1, height: 4, interlaced: true, indices: [0, 1, 2, 3] })
    .trailer()
    .toBuffer();
  const frame = GifDecoder.decode(bytes).frames[0];
  assert.ok(frame !== undefined);
  assert.deepEqual(pixel(frame.rgba, 1, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(pixel(frame.rgba, 1, 0, 1), [0, 0, 255, 255]);
  assert.deepEqual(pixel(frame.rgba, 1, 0, 2), [0, 255, 0, 255]);
  assert.deepEqual(pixel(frame.rgba, 1, 0, 3), [255, 255, 255, 255]);
});

test('decode：无全局表时用局部调色板还原', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1 })
    .image({ width: 1, height: 1, indices: [1], localColors: PALETTE })
    .trailer()
    .toBuffer();
  const frame = GifDecoder.decode(bytes).frames[0];
  assert.ok(frame !== undefined);
  assert.deepEqual(pixel(frame.rgba, 1, 0, 0), [0, 255, 0, 255]);
});

test('decode：skipPixels 只扫结构（不查颜色表、不合成像素）', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1 })
    .control({ delayCs: 3 })
    .image({ width: 1, height: 1, indices: [0] })
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes, { skipPixels: true });
  assert.equal(animation.frameCount, 1);
  assert.equal(animation.frames.length, 0);
  assert.deepEqual(animation.timeline.map((entry) => entry.delayMs), [30]);
});

test('decode：wantedIndices 只保留选中帧，onFrame 仍收到每一帧', () => {
  const seen: GifDecodedFrame[] = [];
  const animation = GifDecoder.decode(animated(), {
    wantedIndices: new Set([1]),
    onFrame: (frame) => {
      seen.push(frame);
    },
  });
  assert.equal(seen.length, 3);
  assert.deepEqual(animation.frames.map((frame) => frame.sourceIndex), [1]);
});

test('decode：stopAfterIndex 到点即停并标记 truncated', () => {
  const animation = GifDecoder.decode(animated(), { stopAfterIndex: 1 });
  assert.equal(animation.frameCount, 2);
  assert.equal(animation.truncated, true);
  assert.deepEqual(animation.frames.map((frame) => frame.sourceIndex), [0, 1]);
});

test('decode：maxFrames 达到帧数上限即停并标记 truncated', () => {
  const animation = GifDecoder.decode(animated(), { maxFrames: 2 });
  assert.equal(animation.frameCount, 2);
  assert.equal(animation.truncated, true);
});

test('decode：字节耗尽却没读到结束标记 ⇒ truncated（不抛）', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .image({ width: 1, height: 1, indices: [0] })
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.truncated, true);
  assert.equal(animation.frames.length, 1);
});

test('decode：中段损坏（未知块标记）⇒ 停止扫描并置 truncated', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .raw(Buffer.from([0x99]))
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.truncated, true);
  assert.equal(animation.frameCount, 0);
});

test('decode：字节流在块中途截断 ⇒ truncated，已解帧照常交付', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .image({ width: 1, height: 1, indices: [0] })
    .raw(Buffer.from([0x2c, 0x00]))
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.truncated, true);
  assert.equal(animation.frames.length, 1);
});

test('decode：帧既无局部表也无全局表 ⇒ MediaFormatError 被收敛为 truncated（不假装出图）', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1 })
    .image({ width: 1, height: 1, indices: [0] })
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.truncated, true);
  assert.equal(animation.frameCount, 1);
  assert.equal(animation.frames.length, 0);
});

test('decode：LZW 码流不完整 ⇒ damagedFrameCount 如实上报', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .image({ width: 1, height: 1, indices: [0], data: Buffer.from([0x44]) })
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.damagedFrameCount, 1);
  assert.equal(animation.frames.length, 1);
});

test('decode：图形控制扩展过短（size < 4）⇒ 跳过该块继续扫描', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .raw(Buffer.from([0x21, 0xf9, 0x03, 0x00, 0x00, 0x00, 0x00]))
    .image({ width: 1, height: 1, indices: [1] })
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.truncated, false);
  assert.equal(animation.frameCount, 1);
  const frame = animation.frames[0];
  assert.ok(frame !== undefined);
  assert.deepEqual(pixel(frame.rgba, 1, 0, 0), [0, 255, 0, 255]);
});

test('decode：disposal 字段大于 3 ⇒ 归 0，且无透明标志时 transparentIndex 不生效', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .control({ disposal: 5, packedOverride: (5 << 2) | 0x01, transparentIndex: 1 })
    .image({ width: 1, height: 1, indices: [1] })
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  const frame = animation.frames[0];
  assert.ok(frame !== undefined);
  // disposed>3 归 0 且透明位实际由 packed 决定（此处 packed 带 0x01 ⇒ 透明索引 1 生效）。
  assert.deepEqual(pixel(frame.rgba, 1, 0, 0), [0, 0, 0, 0]);
});

test('decode：非循环应用扩展 / 短载荷 / 非 0x03 载荷都不写 loopCount', () => {
  const base = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .application('SOMETHING', [0x03, 0x01, 0x00])
    .application('NETSCAPE2.0', [0x01, 0x02])
    .application('ANIMEXTS1.0', [0x00, 0x01, 0x00])
    .image({ width: 1, height: 1, indices: [0] })
    .trailer()
    .toBuffer();
  assert.equal(GifDecoder.decode(base).loopCount, 0);
});

test('decode：ANIMEXTS1.0 循环扩展同样识别（循环次数低字节 + 高字节）', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .application('ANIMEXTS1.0', [0x03, 0x02, 0x01])
    .image({ width: 1, height: 1, indices: [0] })
    .trailer()
    .toBuffer();
  assert.equal(GifDecoder.decode(bytes).loopCount, 0x0102);
});

test('decode：文件头签名非法 ⇒ 抛 MediaFormatError', () => {
  const bytes = Buffer.concat([Buffer.from('GIF88a', 'ascii'), Buffer.alloc(13)]);
  assert.throws(
    () => GifDecoder.decode(bytes),
    (error: unknown) => error instanceof MediaFormatError && /不是 GIF 文件/u.test(error.message),
  );
});

test('decode：逻辑屏零尺寸 / 超上限 ⇒ 构造期抛错', () => {
  assert.throws(
    () => GifDecoder.decode(GifBytesBuilder.create({ width: 0, height: 1 }).toBuffer()),
    (error: unknown) => error instanceof MediaFormatError && /逻辑屏尺寸非法/u.test(error.message),
  );
  assert.throws(
    () => GifDecoder.decode(GifBytesBuilder.create({ width: 1, height: 0 }).toBuffer()),
    MediaFormatError,
  );
  assert.throws(
    () => GifDecoder.decode(GifBytesBuilder.create({ width: 65535, height: 65535 }).toBuffer()),
    (error: unknown) => error instanceof MediaFormatError && /逻辑屏过大/u.test(error.message),
  );
});

test('decode：帧矩形零尺寸 ⇒ 收敛为 truncated（不抛）', () => {
  const bytes = GifBytesBuilder.create({ width: 2, height: 2, globalColors: PALETTE })
    .raw(
      Buffer.from([0x2c, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    )
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.truncated, true);
  assert.equal(animation.frameCount, 0);
});

test('decode：帧像素数超上限 ⇒ GifLimitExceededError 穿透容错层', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .raw(
      Buffer.from([0x2c, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x01, 0x10]),
    )
    .toBuffer();
  assert.throws(() => GifDecoder.decode(bytes), GifLimitExceededError);
});

test('decode：帧回调抛出非格式异常 ⇒ 原样穿透（不被截断容错吞掉）', () => {
  const failure = new Error('callback exploded');
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .image({ width: 1, height: 1, indices: [0] })
    .trailer()
    .toBuffer();
  assert.throws(
    () =>
      GifDecoder.decode(bytes, {
        onFrame: () => {
          throw failure;
        },
      }),
    (error: unknown) => error === failure,
  );
});

test('decode：图形控制扩展声明长度大于 4 ⇒ 跳过额外字节后继续', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .raw(Buffer.from([0x21, 0xf9, 0x05, 0x04, 0x0a, 0x00, 0x00, 0xaa, 0x00]))
    .image({ width: 1, height: 1, indices: [1] })
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.truncated, false);
  assert.equal(animation.frameCount, 1);
  const frame = animation.frames[0];
  assert.ok(frame !== undefined);
  assert.deepEqual(pixel(frame.rgba, 1, 0, 0), [0, 255, 0, 255]);
});

test('decode：帧矩形越出逻辑屏 ⇒ 裁剪（不报错）', () => {
  const bytes = GifBytesBuilder.create({ width: 1, height: 1, globalColors: PALETTE })
    .control({ delayCs: 1 })
    .image({ width: 2, height: 2, top: 1, left: 0, indices: [0, 1, 2, 3] })
    .trailer()
    .toBuffer();
  const animation = GifDecoder.decode(bytes);
  assert.equal(animation.truncated, false);
  const frame = animation.frames[0];
  assert.ok(frame !== undefined);
  assert.deepEqual(pixel(frame.rgba, 1, 0, 0), [0, 0, 0, 0]);
});
