/**
 * 覆盖补测：`src/kernel/media/imageProbe.ts`。
 *
 * 既有用例只验了 PNG / 简单 JPEG；本文件逐格式补齐容器分支：GIF87a/GIF89a、
 * JPEG 的 APP 段跳过 / SOF 命中 / 无 SOF / 零长度段、WebP 的 VP8X / VP8L / VP8 / 未知块、
 * BMP（含负高度）、以及扩展名兜底（.svg / .ico / 其它）与长度不足的早退。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ImageProbe } from '../../../../src/kernel/media/imageProbe.ts';

/** 构造 PNG 头（宽高写在 IHDR 的固定偏移）。 */
const pngOf = (width: number, height: number): Buffer => {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

/** 构造 GIF 头。 */
const gifOf = (signature: string, width: number, height: number): Buffer => {
  const bytes = Buffer.alloc(10);
  bytes.write(signature, 0, 'ascii');
  bytes.writeUInt16LE(width, 6);
  bytes.writeUInt16LE(height, 8);
  return bytes;
};

/**
 * 构造 JPEG 头。
 * @param segments 段列表（marker / 载荷）。
 * @param sof 是否在其后追加 SOF0 段（宽高写在该段内）。
 */
const jpegOf = (
  segments: readonly { readonly marker: number; readonly payload: readonly number[] }[],
  sof?: { readonly width: number; readonly height: number },
): Buffer => {
  const chunks: number[] = [0xff, 0xd8];
  for (const segment of segments) {
    chunks.push(0xff, segment.marker);
    const length = segment.payload.length + 2;
    chunks.push((length >> 8) & 0xff, length & 0xff);
    chunks.push(...segment.payload);
  }
  if (sof !== undefined) {
    chunks.push(0xff, 0xc0, 0x00, 0x11, 0x08);
    chunks.push((sof.height >> 8) & 0xff, sof.height & 0xff);
    chunks.push((sof.width >> 8) & 0xff, sof.width & 0xff);
    chunks.push(0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01);
  }
  return Buffer.from(chunks);
};

/** 构造 WebP 容器（RIFF + WEBP + 指定块）。 */
const webpOf = (chunk: string, payload: readonly { readonly offset: number; readonly bytes: readonly number[] }[]): Buffer => {
  const bytes = Buffer.alloc(40);
  bytes.write('RIFF', 0, 'ascii');
  bytes.writeUInt32LE(32, 4);
  bytes.write('WEBP', 8, 'ascii');
  bytes.write(chunk, 12, 'ascii');
  for (const part of payload) {
    for (const [index, value] of part.bytes.entries()) {
      bytes[part.offset + index] = value;
    }
  }
  return bytes;
};

/** 构造 BMP 头（宽高在偏移 18 / 22）。 */
const bmpOf = (width: number, height: number): Buffer => {
  const bytes = Buffer.alloc(26);
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  bytes.writeInt32LE(width, 18);
  bytes.writeInt32LE(height, 22);
  return bytes;
};

test('PNG：魔数匹配即按 IHDR 偏移读宽高', () => {
  assert.deepEqual(ImageProbe.probe(pngOf(1920, 1080)), {
    mediaType: 'image/png',
    width: 1920,
    height: 1080,
  });
});

test('PNG：长度不足 24 字节或魔数不符 ⇒ 不认', () => {
  assert.equal(ImageProbe.probe(Buffer.from([0x89, 0x50])), undefined);
  const wrongMagic = pngOf(1, 1);
  wrongMagic[0] = 0x00;
  assert.equal(ImageProbe.probe(wrongMagic, '.bin'), undefined);
});

test('GIF：87a / 89a 两个签名都认，尺寸小端读取', () => {
  assert.deepEqual(ImageProbe.probe(gifOf('GIF87a', 320, 240)), {
    mediaType: 'image/gif',
    width: 320,
    height: 240,
  });
  assert.deepEqual(ImageProbe.probe(gifOf('GIF89a', 1, 2)), {
    mediaType: 'image/gif',
    width: 1,
    height: 2,
  });
});

test('GIF：长度不足 10 或签名不符 ⇒ 不认', () => {
  assert.equal(ImageProbe.probe(Buffer.from('GIF89a', 'ascii')), undefined);
  assert.equal(ImageProbe.probe(gifOf('GIF00a', 1, 1), '.png'), undefined);
});

test('JPEG：跳过带长度段后命中 SOF 取尺寸（高度在前）', () => {
  const bytes = jpegOf([{ marker: 0xe0, payload: [1, 2, 3, 4] }], { width: 800, height: 600 });
  assert.deepEqual(ImageProbe.probe(bytes), {
    mediaType: 'image/jpeg',
    width: 800,
    height: 600,
  });
});

test('JPEG：非 FF 字节逐个跳过，扫描不到 SOF 时仍如实返回 jpeg（尺寸 undefined）', () => {
  const bytes = Buffer.from([0xff, 0xd8, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  assert.deepEqual(ImageProbe.probe(bytes), {
    mediaType: 'image/jpeg',
    width: undefined,
    height: undefined,
  });
});

test('JPEG：零长度段按 +2 前进（不吞字节、不死循环）', () => {
  const bytes = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe1, 0x00, 0x00, // 声明长度 0 的 APP1（非法但必须被跳过）
    0xff, 0xc2, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x00, 0xc8, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11,
    0x01, 0x03, 0x11, 0x01,
  ]);
  assert.deepEqual(ImageProbe.probe(bytes), {
    mediaType: 'image/jpeg',
    width: 200,
    height: 300,
  });
});

test('JPEG：长度不足 4 或 SOI 不符 ⇒ 不认', () => {
  assert.equal(ImageProbe.probe(Buffer.from([0xff, 0xd8])), undefined);
  assert.equal(ImageProbe.probe(Buffer.from([0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])), undefined);
});

test('WebP/VP8X：24/27 偏移的 24 位小端值 +1', () => {
  const bytes = webpOf('VP8X', [
    { offset: 24, bytes: [0x1f, 0x03, 0x00] },
    { offset: 27, bytes: [0x8f, 0x01, 0x00] },
  ]);
  assert.deepEqual(ImageProbe.probe(bytes), {
    mediaType: 'image/webp',
    width: 800,
    height: 400,
  });
});

test('WebP/VP8L：21 偏移的 32 位小端位域拆宽高', () => {
  // width-1 = 0x2ff（768）、height-1 = 0x12f（304）
  const bits = (0x12f << 14) | 0x2ff;
  const bytes = webpOf('VP8L', [
    {
      offset: 21,
      bytes: [bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff],
    },
  ]);
  assert.deepEqual(ImageProbe.probe(bytes), {
    mediaType: 'image/webp',
    width: 768,
    height: 304,
  });
});

test('WebP/VP8 ：26/28 偏移的 16 位小端值取低 14 位', () => {
  const bytes = webpOf('VP8 ', [
    { offset: 26, bytes: [0x20, 0x03] },
    { offset: 28, bytes: [0x58, 0x02] },
  ]);
  assert.deepEqual(ImageProbe.probe(bytes), {
    mediaType: 'image/webp',
    width: 800,
    height: 600,
  });
});

test('WebP：未知块 ⇒ 认格式但不报尺寸', () => {
  assert.deepEqual(ImageProbe.probe(webpOf('ABCD', [])), {
    mediaType: 'image/webp',
    width: undefined,
    height: undefined,
  });
});

test('WebP：非 RIFF / 非 WEBP / 长度不足 30 ⇒ 不认', () => {
  const wrongRiff = webpOf('VP8X', []);
  wrongRiff.write('RIFX', 0, 'ascii');
  assert.equal(ImageProbe.probe(wrongRiff), undefined);
  const wrongWebp = webpOf('VP8X', []);
  wrongWebp.write('WEBQ', 8, 'ascii');
  assert.equal(ImageProbe.probe(wrongWebp), undefined);
  assert.equal(ImageProbe.probe(Buffer.from('RIFF____WEBPVP8X', 'ascii')), undefined);
});

test('BMP：BM 魔数 + 负高度取绝对值', () => {
  assert.deepEqual(ImageProbe.probe(bmpOf(64, 32)), {
    mediaType: 'image/bmp',
    width: 64,
    height: 32,
  });
  assert.deepEqual(ImageProbe.probe(bmpOf(64, -32)), {
    mediaType: 'image/bmp',
    width: 64,
    height: 32,
  });
});

test('BMP：长度不足 26 或魔数不符 ⇒ 不认', () => {
  assert.equal(ImageProbe.probe(Buffer.from('BM')), undefined);
  const wrongMagic = bmpOf(1, 1);
  wrongMagic[0] = 0x00;
  assert.equal(ImageProbe.probe(wrongMagic), undefined);
});

test('扩展名兜底：.svg / .ico 认格式，其它扩展名与缺省返回 undefined', () => {
  const unknown = Buffer.from('not-an-image');
  assert.deepEqual(ImageProbe.probe(unknown, '.svg'), {
    mediaType: 'image/svg+xml',
    width: undefined,
    height: undefined,
  });
  assert.deepEqual(ImageProbe.probe(unknown, '.ico'), {
    mediaType: 'image/x-icon',
    width: undefined,
    height: undefined,
  });
  assert.equal(ImageProbe.probe(unknown, '.txt'), undefined);
  assert.equal(ImageProbe.probe(unknown), undefined);
});
