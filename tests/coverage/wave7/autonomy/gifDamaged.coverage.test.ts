/**
 * wave7 补测 · GIF 源内损坏帧说明（`GifFrameExtractor` 的 `damagedFrameCount` 分支）。
 *
 * 为什么用桩：真实 `GifDecoder` 在**结构扫描**（`skipPixels`）路径上不合成像素，
 * 因此 `damagedFrameCount` 恒为 0（见报告「不可达」）；该分支只能由解码器返回
 * 非零计数时触发。本文件把 `GifDecoder.decode` 换成桩，只验证提取器把该事实写进 notes。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

vi.mock('../../../../src/kernel/media/gifDecoder.ts', () => ({
  GifDecoder: {
    decode: (_bytes: Uint8Array, options: { readonly skipPixels?: boolean } | undefined): unknown => {
      if (options?.skipPixels === true) {
        return {
          width: 4,
          height: 4,
          loopCount: 0,
          frameCount: 1,
          totalDurationMs: 40,
          timeline: [{ sourceIndex: 0, timestampMs: 0, delayMs: 40 }],
          frames: [],
          damagedFrameCount: 1,
          truncated: false,
        };
      }
      return {
        damagedFrameCount: 1,
        frames: [
          {
            sourceIndex: 0,
            timestampMs: 0,
            delayMs: 40,
            rgba: new Uint8Array([255, 0, 0, 255]),
            width: 1,
            height: 1,
          },
        ],
      };
    },
  },
}));

import { GifFrameExtractor } from '../../../../src/kernel/adapters/media/gifFrameExtractor.ts';
import { FrameEncoder } from '../../../../src/kernel/media/frameEncoder.ts';
import type { FrameExtractionRequest } from '../../../../src/contracts/ports/media/frameExtractor/frameExtractionRequest.ts';

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const requestOf = (absolutePath: string): FrameExtractionRequest => ({
  absolutePath,
  probe: {
    kind: 'gif',
    container: 'gif',
    codec: undefined,
    width: undefined,
    height: undefined,
    durationMs: undefined,
    frameCount: undefined,
    frameRate: undefined,
    animated: true,
  },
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
});

test('GifFrameExtractor：解码器上报损坏帧时写进 notes（源内损坏不静默）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(root);
  const file = join(root, 'damaged.gif');
  writeFileSync(file, Buffer.from('GIF89a'));
  const extractor = new GifFrameExtractor(1024 * 1024, new FrameEncoder(4096, 5 * 1024 * 1024));
  const result = await extractor.extract(requestOf(file));
  assert.match(result.notes.join('\n'), /压缩数据不完整/u);
  assert.equal(result.frames.length, 1);
});
