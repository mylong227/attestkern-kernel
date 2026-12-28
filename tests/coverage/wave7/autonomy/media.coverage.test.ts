/**
 * wave7 补测 · 媒体适配器（GIF 帧提取 / sharp 缩放）。
 *
 * - `GifFrameExtractor`：源内损坏帧的说明、缩放过的帧计数说明（`shrunk`）；
 * - `SharpImageResizer`：依赖不可用时降级，失败缓存仅属于当前实例。
 *
 * 图像全部用内存构造器生成，不 spawn ffmpeg / 不依赖网络。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

import { FrameEncoder } from '../../../../src/kernel/media/frameEncoder.ts';
import { GifFrameExtractor } from '../../../../src/kernel/adapters/media/gifFrameExtractor.ts';
import { SharpImageResizer } from '../../../../src/kernel/adapters/media/sharpImageResizer.ts';
import { GifBytesBuilder, PALETTE } from '../../wave4/media-context/gifBytes.ts';
import type { FrameExtractionRequest } from '../../../../src/contracts/ports/media/frameExtractor/frameExtractionRequest.ts';
import type { MediaProbeInfo } from '../../../../src/contracts/ports/media/mediaTypes/mediaProbeInfo.ts';

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const probeOf = (): MediaProbeInfo => ({
  kind: 'gif',
  container: 'gif',
  codec: undefined,
  width: undefined,
  height: undefined,
  durationMs: undefined,
  frameCount: undefined,
  frameRate: undefined,
  animated: true,
});

const requestOf = (absolutePath: string, overrides: Partial<FrameExtractionRequest> = {}): FrameExtractionRequest => ({
  absolutePath,
  probe: probeOf(),
  selection: {
    strategy: 'uniform',
    maxFrames: 3,
    startMs: 0,
    endMs: undefined,
    sceneThreshold: 0.3,
    maxDimension: 4096,
    maxFrameBytes: 5 * 1024 * 1024,
    maxTotalBytes: 20 * 1024 * 1024,
  },
  timeoutMs: 5_000,
  ...overrides,
});

/** 写一个 4×4 两帧 GIF（大画布用于触发等比缩小）。 */
const largeGifOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(root);
  const file = join(root, 'large.gif');
  const indices = new Array<number>(16).fill(0).map((_value, index) => index % PALETTE.length);
  const bytes = GifBytesBuilder.create({ width: 4, height: 4, globalColors: PALETTE })
    .control({ delayCs: 20 })
    .image({ width: 4, height: 4, indices })
    .control({ delayCs: 20 })
    .image({ width: 4, height: 4, indices: [...indices].reverse() })
    .trailer()
    .toBuffer();
  writeFileSync(file, bytes);
  return file;
};

test('GifFrameExtractor：帧被等比缩小 ⇒ notes 统计缩小帧数', async () => {
  const extractor = new GifFrameExtractor(1024 * 1024, new FrameEncoder(2, 5 * 1024 * 1024));
  const file = largeGifOf();
  const result = await extractor.extract(
    requestOf(file, {
      selection: {
        ...requestOf(file).selection,
        maxDimension: 2,
        maxFrames: 2,
      },
    }),
  );
  assert.equal(result.frames.length > 0, true);
  assert.match(result.notes.join('\n'), /已等比缩小/u);
  assert.ok(result.frames.every((frame) => Math.max(frame.width, frame.height) <= 2));
});

test('SharpImageResizer：每次重编码都超预算 ⇒ 触达尝试次数上限后放弃', async () => {
  const resizer = new SharpImageResizer();
  const { PngEncoder } = await import('../../../../src/kernel/media/pngEncoder.ts');
  const rgba = new Uint8Array(300 * 300 * 4);
  let seed = 7;
  for (let index = 0; index < rgba.length; index += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    rgba[index] = seed % 256;
  }
  const bytes = PngEncoder.encode({ rgba, width: 300, height: 300 });
  const outcome = await resizer.resize({
    bytes,
    mediaType: 'image/png',
    maxBytes: 1,
    maxDimension: 4096,
  });
  assert.equal(outcome, undefined, '缩到尝试上限仍超预算 ⇒ 不交付');
});

test('SharpImageResizer：加载失败只影响本实例，缩放不再尝试加载', async () => {
  const resizer = new SharpImageResizer();
  vi.doMock('sharp', () => ({ default: undefined }));
  try {
    assert.equal(await resizer.available(), false);
    const load = vi.fn(() => ({ default: vi.fn() }));
    vi.doMock('sharp', load);
    assert.equal(await resizer.resize({
      bytes: Buffer.from('x'), mediaType: 'image/png', maxBytes: 10, maxDimension: 10,
    }), undefined);
    assert.equal(await resizer.available(), false);
    assert.equal(load.mock.calls.length, 0);
    assert.equal(await new SharpImageResizer().available(), true);
    assert.equal(load.mock.calls.length, 1);
  } finally {
    vi.doUnmock('sharp');
  }
});
