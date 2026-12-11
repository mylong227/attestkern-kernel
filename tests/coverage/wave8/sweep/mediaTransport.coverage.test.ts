/**
 * wave8 / cov-ab 清扫 · 媒体与 WebSocket 长尾一批（全部注入桩，不落盘）：
 *
 * - `MediaFrameBudget`：总字节预算的等距裁剪、重编号与「只剩一帧」兜底；
 * - `PngEncoder`：RGBA 尺寸不一致的 fail-closed，以及合法输入的固定块结构；
 * - `MediaSniffer`：静态图扩展名兜底与 MPEG-TS 多点同步字节判定；
 * - `MediaFrameSampler`：单帧取中点、窗口过滤与间隔下限；
 * - `FfmpegStderrParser`：无 Duration 行时如实给 undefined（不是猜 0）；
 * - `FfmpegLocator`：ffprobe 走 PATH 命中与「无目录可推导」两条分支；
 * - `WebSocketSdkSocket`：send/close 透传与工厂注入的连接构造；
 * - `WsFrameCodec`：声明长度超上限（1009）、126/127 扩展长度构造与严格 UTF-8。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { MediaProcessOutcome } from '../../../../src/kernel/adapters/media/mediaProcessRunner.ts';
import { FfmpegLocator } from '../../../../src/kernel/adapters/media/ffmpegLocator.ts';
import { FfmpegStderrParser } from '../../../../src/kernel/media/ffmpegStderrParser.ts';
import { MediaFrameBudget } from '../../../../src/kernel/media/frameEncoder/mediaFrameBudget.ts';
import { MediaFrameSampler } from '../../../../src/kernel/media/mediaFrameSampler.ts';
import { MediaSniffer } from '../../../../src/kernel/media/mediaSniffer.ts';
import { PngEncoder } from '../../../../src/kernel/media/pngEncoder.ts';
import { WebSocketSdkSocket } from '../../../../src/kernel/transport/webSocketSdkSocket.ts';
import { WsFrameCodec } from '../../../../src/kernel/transport/wsFrameCodec.ts';
import type { MediaFrame } from '../../../../src/contracts/ports/media/mediaTypes/mediaFrame.ts';
import type { MinimalWebSocket } from '../../../../src/kernel/transport/webSocketSdkSocket.ts';
import type { MediaProcessRequest } from '../../../../src/kernel/adapters/media/mediaProcessRunner/mediaProcessRequest.ts';
import type { PathBinaryResolver } from '../../../../src/kernel/adapters/media/pathBinaryResolver.ts';

/** 造一帧（只关心字节长度与时间点）。 */
const frameOf = (index: number, timestampMs: number, size: number): MediaFrame => ({
  index,
  timestampMs,
  width: 1,
  height: 1,
  durationMs: undefined,
  mediaType: 'image/png',
  bytes: Buffer.alloc(size, index),
});

/** 记录型最小 WebSocket（不真连网）。 */
class FakeSocket implements MinimalWebSocket {
  public readonly sent: string[] = [];
  public closed = 0;
  public onopen: (() => void) | null = null;
  public onmessage: ((event: { data: unknown }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: ((event: unknown) => void) | null = null;

  public send(text: string): void {
    this.sent.push(text);
  }

  public close(): void {
    this.closed += 1;
  }
}

/** 固定结果的媒体进程桩：按命令名给 version / ffprobe 输出。 */
class StubMediaRunner {
  public readonly requests: MediaProcessRequest[] = [];

  public async run(request: MediaProcessRequest): Promise<MediaProcessOutcome> {
    this.requests.push(request);
    const isFfprobe = request.command.includes('ffprobe');
    return {
      exitCode: 0,
      stdout: Buffer.from(isFfprobe ? 'ffprobe version 6.1.1 Copyright' : 'ffmpeg version 6.1.1 Copyright'),
      stderr: '',
      timedOut: false,
      truncated: false,
      spawnError: undefined,
    };
  }
}

/** 路径解析桩：ffmpeg 恒未命中；ffprobe 可按需命中。 */
class StubResolver {
  public constructor(private readonly probePath: string | undefined) {}

  public resolve(name: string): string | undefined {
    return name === 'ffprobe' ? this.probePath : undefined;
  }
}

const locatorOf = (ffmpegPath: string, probePath: string | undefined): FfmpegLocator =>
  new FfmpegLocator({
    configuredFfmpegPath: ffmpegPath,
    configuredFfprobePath: undefined,
    env: {},
    resolver: new StubResolver(probePath) as unknown as PathBinaryResolver,
    runner: new StubMediaRunner(),
    verifyTimeoutMs: 1_000,
  });

test('MediaFrameBudget：总额超限时逐档等距裁剪并重编号，丢弃数如实', () => {
  const frames = [100, 1000, 100, 1000, 100].map((size, index) => frameOf(index, index * 10, size));
  const outcome = MediaFrameBudget.trim(frames, 1000);
  assert.equal(outcome.dropped, 2);
  assert.equal(outcome.frames.length, 3);
  assert.deepEqual(
    outcome.frames.map((frame) => frame.index),
    [0, 1, 2],
    '裁剪后序号必须连续，否则模型会误判“中间被跳过”',
  );
  assert.deepEqual(
    outcome.frames.map((frame) => frame.bytes.length),
    [100, 100, 100],
  );
});

test('MediaFrameBudget：不限制 / 已达标 / 单帧三种短路不裁剪', () => {
  const frames = [frameOf(0, 0, 500), frameOf(1, 10, 500)];
  assert.equal(MediaFrameBudget.trim(frames, 0).dropped, 0);
  assert.equal(MediaFrameBudget.trim(frames, 2000).dropped, 0);
  assert.equal(MediaFrameBudget.trim([frameOf(0, 0, 999)], 10).dropped, 0);
});

test('MediaFrameBudget：任何等距子集都超限时只保留首帧', () => {
  const frames = [frameOf(0, 0, 900), frameOf(1, 10, 900), frameOf(2, 20, 900)];
  const outcome = MediaFrameBudget.trim(frames, 10);
  assert.equal(outcome.dropped, 2);
  assert.equal(outcome.frames.length, 1);
  assert.equal(outcome.frames[0]?.index, 0);
});

test('PngEncoder：RGBA 字节数与尺寸不符时 fail-closed 抛 RangeError', () => {
  assert.throws(
    () => PngEncoder.encode({ rgba: new Uint8Array(3), width: 1, height: 1 }),
    /PNG 编码入参不一致/u,
  );
});

test('PngEncoder：合法 RGBA 产出签名 + IHDR + IDAT + IEND', () => {
  const png = PngEncoder.encode({ rgba: new Uint8Array([255, 0, 0, 255]), width: 1, height: 1 });
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.toString('latin1', 12, 16), 'IHDR');
  assert.equal(png.toString('latin1', png.length - 8, png.length - 4), 'IEND');
});

test('MediaSniffer：静态图扩展名在魔数不识时仍归 image，空扩展名归 unknown', () => {
  const image = MediaSniffer.sniff(Buffer.from('not-an-image'), '.png');
  assert.equal(image.kind, 'image');
  assert.equal(image.container, 'png');
  assert.equal(image.animated, false);
  const unknown = MediaSniffer.sniff(Buffer.from('not-a-media'), '');
  assert.equal(unknown.kind, 'unknown');
  assert.equal(unknown.container, 'unknown');
});

test('MediaSniffer：MPEG-TS 需要三个 188 字节同步点才判定', () => {
  const bytes = Buffer.alloc(188 * 2 + 2);
  bytes[0] = 0x47;
  bytes[188] = 0x47;
  bytes[188 * 2] = 0x47;
  const info = MediaSniffer.sniff(bytes, '.bin');
  assert.equal(info.kind, 'video');
  assert.equal(info.container, 'mpegts');
  const onlyOneSync = Buffer.alloc(188 * 2 + 2);
  onlyOneSync[0] = 0x47;
  assert.equal(MediaSniffer.sniff(onlyOneSync, '.bin').kind, 'unknown');
});

test('MediaFrameSampler：单帧上限取窗口中点，窗口外候选不参与', () => {
  const candidates = [0, 100, 200, 300].map((timestampMs, index) => ({
    sourceIndex: index,
    timestampMs,
    delayMs: 100,
  }));
  const picked = MediaFrameSampler.uniform(candidates, 0, 250, 1);
  assert.equal(picked.length, 1);
  assert.equal(picked[0]?.timestampMs, 100, '3 帧窗口的中点是下标 1（floor(2/2)）');
  assert.equal(MediaFrameSampler.uniform(candidates, 1000, undefined, 2).length, 0);
  assert.equal(MediaFrameSampler.intervalSeconds(0, 100, 200), 0.001);
});

test('FfmpegStderrParser：有输入行无 Duration 行时如实 undefined（不猜 0）', () => {
  const facts = FfmpegStderrParser.parse(
    "Input #0, mov,mp4,m4a,3gp, from 'clip.mp4':\n" +
      '  Stream #0:0: Video: h264, yuv420p, 320x240, 10 fps',
  );
  assert.ok(facts !== undefined);
  assert.equal(facts.durationMs, undefined);
  assert.equal(facts.width, 320);
  assert.equal(facts.height, 240);
  assert.equal(facts.frameRate, 10);
});

test('FfmpegLocator：ffprobe 走 PATH 命中时直接返回', async () => {
  const location = await locatorOf('C:\\tools\\ffmpeg.exe', 'C:\\bin\\ffprobe.exe').locate();
  assert.equal(location.ffmpegPath, 'C:\\tools\\ffmpeg.exe');
  assert.equal(location.ffprobePath, 'C:\\bin\\ffprobe.exe');
  assert.match(location.reason, /ffprobe/u);
});

test('FfmpegLocator：ffmpeg 只有裸名（无可推导目录）时同目录候选为 undefined', async () => {
  const location = await locatorOf('ffmpeg', undefined).locate();
  assert.equal(location.ffmpegPath, 'ffmpeg');
  assert.equal(location.ffprobePath, undefined);
  assert.match(location.reason, /退化到 ffmpeg 输出解析/u);
});

test('WebSocketSdkSocket：send/close 原样透传，工厂注入的 socket 被包装', () => {
  const socket = new FakeSocket();
  const adapter = new WebSocketSdkSocket(socket);
  adapter.send('hello');
  adapter.close();
  assert.deepEqual(socket.sent, ['hello']);
  assert.equal(socket.closed, 1);

  const factorySocket = new FakeSocket();
  const connected = WebSocketSdkSocket.connect('ws://example.invalid', () => factorySocket);
  connected.send('x');
  assert.deepEqual(factorySocket.sent, ['x']);
});

test('WsFrameCodec：声明长度超过 8 MiB 直接 1009 关闭（不预分配缓冲）', () => {
  const header = Buffer.alloc(14);
  header[0] = 0x81;
  header[1] = 0xff;
  header.writeBigUInt64BE(BigInt(WsFrameCodec.MAX_FRAME_BYTES + 1), 2);
  const step = WsFrameCodec.parse(header, 'server');
  assert.equal(step.kind, 'error');
  assert.equal(step.kind === 'error' ? step.code : 0, 1009);
});

test('WsFrameCodec：126/127 扩展长度构造后可按同一角色解析回来', () => {
  const mid = Buffer.alloc(126, 0x61);
  const midFrame = WsFrameCodec.buildDataFrame(mid, 0x2, 'server');
  assert.equal(midFrame[1], 126, '126 是转义标记而不是长度');
  const midParsed = WsFrameCodec.parse(midFrame, 'client');
  assert.equal(midParsed.kind, 'frame');
  assert.equal(midParsed.kind === 'frame' ? midParsed.frame.payload.length : 0, 126);

  const long = Buffer.alloc(70_000, 0x62);
  const longFrame = WsFrameCodec.buildDataFrame(long, 0x2, 'server');
  assert.equal(longFrame[1], 127, '127 是 64 位长度转义');
  const longParsed = WsFrameCodec.parse(longFrame, 'client');
  assert.equal(longParsed.kind, 'frame');
  assert.equal(longParsed.kind === 'frame' ? longParsed.frame.payload.length : 0, 70_000);
});

test('WsFrameCodec：客户端掩码帧可解，非法 UTF-8 文本帧按 1007 拒绝', () => {
  const payload = Buffer.from('hi');
  const clientFrame = WsFrameCodec.buildDataFrame(payload, 0x1, 'client');
  const parsed = WsFrameCodec.parse(clientFrame, 'server');
  assert.equal(parsed.kind, 'frame');
  assert.equal(parsed.kind === 'frame' ? parsed.frame.payload.toString() : '', 'hi');

  const bad = WsFrameCodec.decodeText(Buffer.from([0xff, 0xfe]));
  assert.equal(bad.ok, false);
  assert.equal(bad.ok ? 0 : bad.code, 1007);
});

