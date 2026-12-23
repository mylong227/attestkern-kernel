// media 域迁回判据（M22）——解码栈 / 嗅探 / PNG 编码 / 装配缝 / 工具注册。
// 覆盖：MediaSniffer（魔数判定）、GifDecoder（1×1 GIF 解码链）、PngEncoder（签名与 IHDR）、
// MediaStackAssembler（恒装配产物形状）、registerAuxiliaryTools（view_image / view_media 注册）。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MediaSniffer } from '../../src/kernel/media/mediaSniffer.ts';
import { Crc32 } from '../../src/kernel/media/crc32.ts';
import { GifDecoder } from '../../src/kernel/media/gifDecoder.ts';
import { PngEncoder } from '../../src/kernel/media/pngEncoder.ts';
import { MediaStackAssembler } from '../../src/kernel/config/mediaStackAssembler.ts';
import { RegistryToolPort } from '../../src/kernel/adapters/tool/registryToolPort.ts';
import { ToolPackageInstaller } from '../../src/kernel/adapters/tool/toolPackageInstaller.ts';
import { SupportTools } from '../../src/kernel/composition/tools/supportTools.ts';

/** 经典 1×1 透明 GIF87a（43 字节，自带 LZW 最小码流）。 */
const GIF_1X1 = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

test('CRC32：标准向量、带偏移区间和空输入使用同一张表', () => {
  assert.equal(Crc32.of(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(Crc32.of(Buffer.from('x123456789y'), 1, 10), 0xcbf43926);
  assert.equal(Crc32.of(new Uint8Array()), 0);
});

test('MediaSniffer：魔数判定 GIF / PNG / 未知', () => {
  const gif = MediaSniffer.sniff(GIF_1X1, 'a.gif');
  assert.equal(gif.kind, 'gif');
  assert.equal(gif.width, 1);
  const png = MediaSniffer.sniff(
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]),
    'a.png',
  );
  assert.equal(png.kind, 'image'); // MediaKind 是粗粒度：静态图片归 image，转介 view_image
  const unknown = MediaSniffer.sniff(Buffer.from('not media at all'), 'a.txt');
  assert.equal(unknown.kind, 'unknown');
});

test('GifDecoder：1×1 GIF 全链解码（LZW + 帧合成）', () => {
  const animation = GifDecoder.decode(GIF_1X1);
  assert.equal(animation.width, 1);
  assert.equal(animation.height, 1);
  assert.ok(animation.frameCount >= 1);
  const frame = animation.frames[0];
  assert.ok(frame !== undefined);
  assert.equal(frame.rgba.length, 1 * 1 * 4);
});

test('PngEncoder：RGBA 栅格 → PNG 签名 + IHDR 尺寸', () => {
  const rgba = new Uint8Array(2 * 3 * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 200;
    rgba[i + 1] = 20;
    rgba[i + 2] = 30;
    rgba[i + 3] = 255;
  }
  const png = PngEncoder.encode({ rgba, width: 2, height: 3 });
  assert.deepEqual([...png.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // IHDR 宽高（大端）：偏移 16..20 = width，20..24 = height
  assert.equal(png.readUInt32BE(16), 2);
  assert.equal(png.readUInt32BE(20), 3);
});

test('MediaStackAssembler.assemble：恒装配，栈形状完整（不 spawn、不定位二进制）', () => {
  const stack = MediaStackAssembler.assemble(undefined, {});
  assert.ok(stack.extractor !== undefined);
  assert.ok(stack.options !== undefined);
  const configured = MediaStackAssembler.assemble(
    { ffmpegPath: 'C:/bin/ffmpeg.exe', ffprobePath: 'C:/bin/ffprobe.exe' },
    {},
  );
  assert.ok(configured.extractor !== undefined);
});

test('首次抽帧期间取消只影响当前请求，视频依赖缺失不阻断 GIF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'media-routing-'));
  try {
    const absolutePath = join(root, 'single.gif');
    writeFileSync(absolutePath, GIF_1X1);
    const { extractor } = MediaStackAssembler.assemble({ ffmpegPath: join(root, 'missing-ffmpeg') }, {});
    const request = {
      absolutePath,
      probe: MediaSniffer.sniff(GIF_1X1, absolutePath),
      selection: {
        strategy: 'uniform' as const, maxFrames: 1, startMs: 0, endMs: undefined,
        maxDimension: 64, maxFrameBytes: 4096, maxTotalBytes: 4096, sceneThreshold: 0.5,
      },
      timeoutMs: 2000,
    };
    const controller = new AbortController();
    const cancelled = extractor.extract({ ...request, signal: controller.signal });
    const other = extractor.extract(request);
    controller.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    assert.equal((await other).frames.length, 1);

    const video = await extractor.extract({
      ...request,
      absolutePath: join(root, 'clip.mp4'),
      probe: { ...request.probe, kind: 'video', container: 'mp4' },
    });
    assert.deepEqual(video.frames, []);
    assert.match(video.notes.join(' '), /missing-ffmpeg/u);
    assert.equal((await extractor.extract(request)).frames.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('媒体包注册 view_image / view_media', () => {
  const stack = MediaStackAssembler.assemble(undefined, {});
  assert.ok(stack);
  const registry = new RegistryToolPort();
  const root = mkdtempSync(join(tmpdir(), 'media-seed-'));
  try {
    const port = new ToolPackageInstaller(registry).install([SupportTools.media(root, stack)]);
    const names = port.list().map(definition => definition.name);
    assert.ok(names.includes('view_image'));
    assert.ok(names.includes('view_media'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
