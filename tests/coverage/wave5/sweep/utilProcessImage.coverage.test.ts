/**
 * wave5 sweep：`config/dpapi`（PowerShell 桩，不真起子进程）与 `media/imageProbe`（纯字节头解析）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

/** 子进程桩：`spawnSync` 一律返回预设结果队列，绝不真起进程。 */
const lane = vi.hoisted(() => {
  class HoistedLane {
    public results: unknown[] = [];
    public readonly calls: unknown[] = [];

    public push(result: unknown): void {
      this.results.push(result);
    }

    public next(input: unknown): unknown {
      this.calls.push(input);
      return this.results.length === 0 ? { status: 0, stdout: '', stderr: '' } : this.results.shift();
    }
  }
  return { lane: new HoistedLane() };
});

vi.mock('node:child_process', () => ({
  spawnSync: (
    command: string,
    args: readonly string[],
    options: { readonly input?: string },
  ): unknown => {
    void command;
    void args;
    return lane.lane.next(options.input);
  },
}));

const { Dpapi } = await import('../../../../src/kernel/config/dpapi.ts');

const dpapi = new Dpapi();
const { ImageProbe } = await import('../../../../src/kernel/media/imageProbe.ts');

test('dpapi：PSModulePath 归一化（去空白 / 去重 / 大小写不敏感 / 首位置顶）', () => {
  const first = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules';
  assert.equal(
    dpapi.modulePathWithWindowsPowerShellFirst(`${first};d:\\ps7\\Modules`, 'C:\\Windows'),
    `${first};d:\\ps7\\Modules`,
  );
  assert.equal(
    dpapi.modulePathWithWindowsPowerShellFirst('d:\\ps7\\Modules; ;c:\\windows\\system32\\windowspowershell\\v1.0\\modules', 'C:\\Windows'),
    `${first};d:\\ps7\\Modules`,
  );
  assert.equal(dpapi.modulePathWithWindowsPowerShellFirst('', 'D:\\Win'), 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\Modules');
});

test('dpapi：available 反映运行平台', () => {
  assert.equal(dpapi.available(), process.platform === 'win32');
});

test('dpapi：protect/unprotect 走 PowerShell 桩、trim、失败语义、缓存淘汰', () => {
  if (process.platform !== 'win32') {
    assert.throws(() => dpapi.protect('secret'), /DPAPI 仅在 Windows 可用/u);
    assert.throws(() => dpapi.unprotect('cipher'), /DPAPI 仅在 Windows 可用/u);
    return;
  }
  lane.lane.results = [];
  lane.lane.calls.length = 0;
  lane.lane.push({ status: 0, stdout: ' A1B2 \n', stderr: '' });
  assert.equal(dpapi.protect('secret-1'), 'A1B2');
  assert.equal(lane.lane.calls.length, 1);
  assert.equal(dpapi.protect('secret-1'), 'A1B2');
  assert.equal(lane.lane.calls.length, 1);

  lane.lane.push({ status: 0, stdout: 'plain', stderr: '' });
  assert.equal(dpapi.unprotect('cipher-1'), 'plain');
  assert.equal(dpapi.unprotect('cipher-1'), 'plain');
  assert.equal(lane.lane.calls.length, 2);

  const invokeWith = (result: unknown): (() => unknown) => {
    lane.lane.push(result);
    return () => dpapi.protect(`boom-${lane.lane.calls.length}`);
  };
  assert.throws(invokeWith({ error: new Error('spawn ENOENT') }), /DPAPI PowerShell 启动失败/u);
  assert.throws(invokeWith({ status: 2, stdout: '', stderr: ' bad ' }), /退出码 2: bad/u);
  assert.throws(invokeWith({ status: 3, stdout: '', stderr: '' }), /退出码 3$/u);

  lane.lane.results = [];
  lane.lane.calls.length = 0;
  for (let i = 0; i < 129; i += 1) {
    lane.lane.push({ status: 0, stdout: `cipher-${i}`, stderr: '' });
    assert.equal(dpapi.protect(`key-${i}`), `cipher-${i}`);
  }
  lane.lane.push({ status: 0, stdout: 'again', stderr: '' });
  assert.equal(dpapi.protect('key-0'), 'again');
  assert.equal(lane.lane.calls.length, 130);
});

test('imageProbe：PNG 魔数 + 尺寸；短文件与错误魔数返回 undefined', () => {
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  assert.deepEqual(ImageProbe.probe(png), { mediaType: 'image/png', width: 640, height: 480 });
  assert.equal(ImageProbe.probe(png.subarray(0, 10)), undefined);
  assert.equal(ImageProbe.probe(Buffer.from('not an image')), undefined);
});

test('imageProbe：GIF87a/GIF89a 与短文件', () => {
  const gif = Buffer.alloc(10);
  gif.write('GIF89a', 0, 'ascii');
  gif.writeUInt16LE(320, 6);
  gif.writeUInt16LE(200, 8);
  assert.deepEqual(ImageProbe.probe(gif), { mediaType: 'image/gif', width: 320, height: 200 });
  const gif87 = Buffer.from(gif);
  gif87.write('GIF87a', 0, 'ascii');
  assert.equal(ImageProbe.probe(gif87)?.mediaType, 'image/gif');
  assert.equal(ImageProbe.probe(Buffer.from('GIF')), undefined);
  assert.equal(ImageProbe.probe(Buffer.from('GIF00a')), undefined);
});

test('imageProbe：JPEG 扫描 SOF；无 SOF 时回退到无尺寸但确认 JPEG', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x00]);
  assert.deepEqual(ImageProbe.probe(jpeg), {
    mediaType: 'image/jpeg',
    width: 640,
    height: 480,
  });
  const noSof = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  assert.deepEqual(ImageProbe.probe(noSof), {
    mediaType: 'image/jpeg',
    width: undefined,
    height: undefined,
  });
  assert.equal(ImageProbe.probe(Buffer.from([0xff, 0xd8, 0x00])), undefined);
  assert.equal(ImageProbe.probe(Buffer.from([0x00, 0x00, 0xff, 0xd8])), undefined);
});

test('imageProbe：WebP 三种容器与未知 chunk', () => {
  const vp8x = Buffer.alloc(30);
  vp8x.write('RIFF', 0, 'ascii');
  vp8x.write('WEBP', 8, 'ascii');
  vp8x.write('VP8X', 12, 'ascii');
  vp8x.writeUIntLE(799, 24, 3);
  vp8x.writeUIntLE(599, 27, 3);
  assert.deepEqual(ImageProbe.probe(vp8x), { mediaType: 'image/webp', width: 800, height: 600 });

  const vp8l = Buffer.alloc(30);
  vp8l.write('RIFF', 0, 'ascii');
  vp8l.write('WEBP', 8, 'ascii');
  vp8l.write('VP8L', 12, 'ascii');
  vp8l.writeUInt32LE((319 & 0x3fff) | ((199 & 0x3fff) << 14), 21);
  assert.deepEqual(ImageProbe.probe(vp8l), { mediaType: 'image/webp', width: 320, height: 200 });

  const vp8 = Buffer.alloc(30);
  vp8.write('RIFF', 0, 'ascii');
  vp8.write('WEBP', 8, 'ascii');
  vp8.write('VP8 ', 12, 'ascii');
  vp8.writeUInt16LE(320, 26);
  vp8.writeUInt16LE(200, 28);
  assert.deepEqual(ImageProbe.probe(vp8), { mediaType: 'image/webp', width: 320, height: 200 });

  const other = Buffer.alloc(30);
  other.write('RIFF', 0, 'ascii');
  other.write('WEBP', 8, 'ascii');
  other.write('XXXX', 12, 'ascii');
  assert.deepEqual(ImageProbe.probe(other), {
    mediaType: 'image/webp',
    width: undefined,
    height: undefined,
  });
  const short = Buffer.alloc(20);
  short.write('RIFF', 0, 'ascii');
  short.write('WEBP', 8, 'ascii');
  assert.equal(ImageProbe.probe(short), undefined);
  const notWebp = Buffer.alloc(30);
  notWebp.write('RIFF', 0, 'ascii');
  notWebp.write('NOPE', 8, 'ascii');
  assert.equal(ImageProbe.probe(notWebp), undefined);
});

test('imageProbe：BMP 尺寸（负高度取绝对值）与扩展名兜底', () => {
  const bmp = Buffer.alloc(30);
  bmp.write('BM', 0, 'ascii');
  bmp.writeInt32LE(64, 18);
  bmp.writeInt32LE(-32, 22);
  assert.deepEqual(ImageProbe.probe(bmp), { mediaType: 'image/bmp', width: 64, height: 32 });
  assert.deepEqual(ImageProbe.probe(Buffer.from('xx'), '.svg'), {
    mediaType: 'image/svg+xml',
    width: undefined,
    height: undefined,
  });
  assert.deepEqual(ImageProbe.probe(Buffer.from('xx'), '.ico'), {
    mediaType: 'image/x-icon',
    width: undefined,
    height: undefined,
  });
  assert.equal(ImageProbe.probe(Buffer.from('xx'), '.png'), undefined);
  assert.equal(ImageProbe.probe(Buffer.from('xx')), undefined);
});
