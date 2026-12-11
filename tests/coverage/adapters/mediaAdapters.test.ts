/**
 * 域 A / media 适配器补测：帧提取（GIF / ffmpeg）、二进制定位、探测链与子进程执行器。
 *
 * 判据口径：全部经依赖注入或临时目录驱动，**不 spawn 真实 ffmpeg / 浏览器**。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, test, vi } from 'vitest';

import type { FrameExtractionRequest } from '../../../src/contracts/ports/media/frameExtractor/frameExtractionRequest.ts';
import type { MediaFrameExtractor } from '../../../src/contracts/ports/media/frameExtractor/mediaFrameExtractor.ts';
import type { MediaProbeInfo } from '../../../src/contracts/ports/media/mediaTypes/mediaProbeInfo.ts';
import type { MediaProbePort } from '../../../src/contracts/ports/media/mediaProbe/mediaProbePort.ts';
import { FrameEncoder } from '../../../src/kernel/media/frameEncoder.ts';
import { PngEncoder } from '../../../src/kernel/media/pngEncoder.ts';
import { BoundedMediaProcessRunner } from '../../../src/kernel/adapters/media/boundedMediaProcessRunner.ts';
import type { FfmpegLocator } from '../../../src/kernel/adapters/media/ffmpegLocator.ts';
import { FfmpegFrameExtractor } from '../../../src/kernel/adapters/media/ffmpegFrameExtractor.ts';
import { FfmpegStderrMediaProbe } from '../../../src/kernel/adapters/media/ffmpegStderrMediaProbe.ts';
import { FfprobeMediaProbe } from '../../../src/kernel/adapters/media/ffprobeMediaProbe.ts';
import { GifFrameExtractor } from '../../../src/kernel/adapters/media/gifFrameExtractor.ts';
import type {
  MediaProcessOutcome,
  MediaProcessRequest,
  MediaProcessRunner,
} from '../../../src/kernel/adapters/media/mediaProcessRunner.ts';
import { MediaProbeChain } from '../../../src/kernel/adapters/media/mediaProbeChain.ts';
import { PathBinaryResolver } from '../../../src/kernel/adapters/media/pathBinaryResolver.ts';
import { RoutingFrameExtractor } from '../../../src/kernel/adapters/media/routingFrameExtractor.ts';
import { SpawnMediaProcessRunner } from '../../../src/kernel/adapters/media/spawnMediaProcessRunner.ts';
import type { SpawnedMediaChild } from '../../../src/kernel/adapters/media/spawnMediaProcessRunner.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-a-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

const PNG_1X1 = PngEncoder.encode({
  rgba: new Uint8Array([0, 0, 0, 255]),
  width: 1,
  height: 1,
});

/** 构造最小动画 GIF：帧列表给「延迟 + 调色板下标」，1×1 画布。 */
const buildGif = (frames: readonly { readonly delayMs: number; readonly pixel: number }[]): Buffer => {
  const parts: Buffer[] = [
    Buffer.from('GIF89a', 'ascii'),
    Buffer.from([0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff, 0xff]),
  ];
  for (const frame of frames) {
    parts.push(
      Buffer.from([
        0x21,
        0xf9,
        0x04,
        0x00,
        frame.delayMs & 0xff,
        (frame.delayMs >> 8) & 0xff,
        0x00,
        0x00,
      ]),
    );
    parts.push(Buffer.from([0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]));
    parts.push(
      frame.pixel === 0
        ? Buffer.from([0x02, 0x02, 0x44, 0x01, 0x00])
        : Buffer.from([0x02, 0x02, 0x4c, 0x01, 0x00]),
    );
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
};

const probeOf = (overrides: Partial<MediaProbeInfo> = {}): MediaProbeInfo => ({
  kind: 'video',
  container: 'mp4',
  codec: undefined,
  width: undefined,
  height: undefined,
  durationMs: undefined,
  frameCount: undefined,
  frameRate: undefined,
  animated: true,
  ...overrides,
});

const requestOf = (
  absolutePath: string,
  overrides: Partial<FrameExtractionRequest> = {},
): FrameExtractionRequest => ({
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

const writeGif = (frames: readonly { readonly delayMs: number; readonly pixel: number }[]): string => {
  const dir = makeTempDir();
  const file = join(dir, 'anim.gif');
  writeFileSync(file, buildGif(frames));
  return file;
};

// ------------------------------- GifFrameExtractor -------------------------------

test('GifFrameExtractor：不支持的分支与文件缺失 / 超体积 / 取消 / 空帧', async () => {
  const extractor = new GifFrameExtractor(1024, new FrameEncoder(4096, 5 * 1024 * 1024));
  assert.equal(extractor.name, 'gif-decoder');
  assert.equal(extractor.supports('gif'), true);
  assert.equal(extractor.supports('video'), false);

  const missing = await extractor.extract(requestOf(join(makeTempDir(), 'nope.gif')));
  assert.equal(missing.frames.length, 0);
  assert.match(missing.notes[0] ?? '', /无法读取/u);

  const bigFile = join(makeTempDir(), 'big.gif');
  writeFileSync(bigFile, buildGif([{ delayMs: 100, pixel: 0 }]));
  const tinyLimit = new GifFrameExtractor(1, new FrameEncoder(4096, 5 * 1024 * 1024));
  const tooBig = await tinyLimit.extract(requestOf(bigFile));
  assert.match(tooBig.notes[0] ?? '', /超过上限/u);

  const controller = new AbortController();
  controller.abort();
  const aborted = await extractor.extract(requestOf(bigFile, { signal: controller.signal }));
  assert.match(aborted.notes[0] ?? '', /取消/u);
  assert.equal(aborted.probe.frameCount, 0);
  assert.equal(aborted.probe.animated, false);

  const emptyFile = join(makeTempDir(), 'empty.gif');
  writeFileSync(
    emptyFile,
    Buffer.concat([
      Buffer.from('GIF89a', 'ascii'),
      Buffer.from([0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00]),
      Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff, 0xff]),
      Buffer.from([0x3b]),
    ]),
  );
  const noFrames = await extractor.extract(requestOf(emptyFile));
  assert.match(noFrames.notes[0] ?? '', /没有图像帧/u);
});

test('GifFrameExtractor：空采样窗口与窗口内无帧分别给出可行动说明', async () => {
  const extractor = new GifFrameExtractor(1024 * 1024, new FrameEncoder(4096, 5 * 1024 * 1024));
  const file = writeGif([
    { delayMs: 200, pixel: 0 },
    { delayMs: 200, pixel: 1 },
  ]);

  const emptyWindow = await extractor.extract(
    requestOf(file, {
      selection: { ...requestOf(file).selection, startMs: 5_000 },
    }),
  );
  assert.match(emptyWindow.notes[0] ?? '', /采样窗口为空/u);

  const noCandidate = await extractor.extract(
    requestOf(file, {
      selection: { ...requestOf(file).selection, startMs: 100, endMs: 150 },
    }),
  );
  assert.match(noCandidate.notes[0] ?? '', /内没有可用帧/u);
});

test('GifFrameExtractor：均匀采样交付 PNG 帧并回填精确元数据', async () => {
  const extractor = new GifFrameExtractor(1024 * 1024, new FrameEncoder(4096, 5 * 1024 * 1024));
  const file = writeGif([
    { delayMs: 200, pixel: 0 },
    { delayMs: 200, pixel: 1 },
    { delayMs: 200, pixel: 0 },
  ]);
  const result = await extractor.extract(requestOf(file, { selection: { ...requestOf(file).selection, maxFrames: 2 } }));
  assert.equal(result.frames.length, 2);
  assert.equal(result.frames[0]?.mediaType, 'image/png');
  assert.equal(result.frames[0]?.width, 1);
  assert.equal(result.probe.kind, 'gif');
  assert.equal(result.probe.frameCount, 3);
  assert.equal(result.probe.animated, true);
  assert.equal(result.probe.frameRate !== undefined, true);
  assert.equal(result.truncated, false);
});

test('GifFrameExtractor：总字节预算裁剪 / 单帧编码失败逐帧说明', async () => {
  const file = writeGif([
    { delayMs: 200, pixel: 0 },
    { delayMs: 200, pixel: 1 },
    { delayMs: 200, pixel: 0 },
  ]);
  const trimmed = await new GifFrameExtractor(1024 * 1024, new FrameEncoder(4096, 5 * 1024 * 1024)).extract(
    requestOf(file, {
      selection: { ...requestOf(file).selection, maxFrames: 3, maxTotalBytes: 10 },
    }),
  );
  assert.equal(trimmed.frames.length, 1);
  assert.equal(trimmed.truncated, true);
  assert.match(trimmed.notes.join('\n'), /总字节超出上限/u);

  const encoderFails = await new GifFrameExtractor(
    1024 * 1024,
    new FrameEncoder(4096, 1),
  ).extract(requestOf(file, { selection: { ...requestOf(file).selection, maxFrames: 2 } }));
  assert.equal(encoderFails.frames.length, 0);
  assert.match(encoderFails.notes.join('\n'), /未交付/u);
});

test('GifFrameExtractor：场景采样命中多帧；画面几乎不变时回退均匀采样', async () => {
  const extractor = new GifFrameExtractor(1024 * 1024, new FrameEncoder(4096, 5 * 1024 * 1024));
  const changing = writeGif([
    { delayMs: 200, pixel: 0 },
    { delayMs: 200, pixel: 1 },
    { delayMs: 200, pixel: 0 },
  ]);
  const sceneRequest = requestOf(changing, {
    selection: { ...requestOf(changing).selection, strategy: 'scene', maxFrames: 3, sceneThreshold: 0.1 },
  });
  const scene = await extractor.extract(sceneRequest);
  assert.equal(scene.frames.length, 3);
  assert.match(scene.notes.join('\n'), /场景采样/u);

  const stable = writeGif([
    { delayMs: 200, pixel: 0 },
    { delayMs: 200, pixel: 0 },
  ]);
  const fallback = await extractor.extract(
    requestOf(stable, {
      selection: { ...requestOf(stable).selection, strategy: 'scene', maxFrames: 3 },
    }),
  );
  assert.equal(fallback.frames.length, 2);
  assert.match(fallback.notes.join('\n'), /回退为均匀采样/u);
});

// ------------------------------ FfmpegFrameExtractor ------------------------------

const locatorOf = (ffmpegPath: string | undefined, reason = 'test-reason'): FfmpegLocator =>
  ({ locate: async () => ({ ffmpegPath, ffprobePath: undefined, version: undefined, reason }) }) as unknown as FfmpegLocator;

const outcomeOf = (overrides: Partial<MediaProcessOutcome> = {}): MediaProcessOutcome => ({
  exitCode: 0,
  stdout: Buffer.alloc(0),
  stderr: '',
  timedOut: false,
  truncated: false,
  spawnError: undefined,
  ...overrides,
});

const runnerOf = (
  outcome: MediaProcessOutcome,
  seen: MediaProcessRequest[] = [],
): MediaProcessRunner => ({
  run: async (request: MediaProcessRequest) => {
    seen.push(request);
    return outcome;
  },
});

const probePortOf = (result: MediaProbeInfo | undefined): MediaProbePort => ({
  name: 'fake-probe',
  probe: async () => result,
});

const ffmpegOptions = (
  overrides: {
    readonly locator?: FfmpegLocator;
    readonly runner?: MediaProcessRunner;
    readonly probe?: MediaProbePort;
    readonly videoFormat?: 'png' | 'jpeg';
  } = {},
) => ({
  locator: overrides.locator ?? locatorOf('/opt/bin/ffmpeg'),
  runner: overrides.runner ?? runnerOf(outcomeOf()),
  probe: overrides.probe ?? probePortOf(undefined),
  videoFormat: overrides.videoFormat ?? ('png' as const),
  jpegQuality: 3,
});

test('FfmpegFrameExtractor：无 ffmpeg / 无法定时长 / 窗口非法均如实失败', async () => {
  const extractor = new FfmpegFrameExtractor(
    ffmpegOptions({ locator: locatorOf(undefined, 'no-ffmpeg') }),
  );
  assert.equal(extractor.name, 'ffmpeg');
  assert.equal(extractor.supports('video'), true);
  assert.equal(extractor.supports('gif'), false);
  const absent = await extractor.extract(requestOf('/tmp/x.mp4'));
  assert.deepEqual(absent.notes, ['no-ffmpeg']);

  const noDuration = await new FfmpegFrameExtractor(ffmpegOptions()).extract(
    requestOf('/tmp/x.mp4'),
  );
  assert.match(noDuration.notes[0] ?? '', /无法确定视频时长/u);

  const badWindow = await new FfmpegFrameExtractor(ffmpegOptions()).extract(
    requestOf('/tmp/x.mp4', {
      probe: probeOf({ durationMs: 1_000 }),
      selection: { ...requestOf('/tmp/x.mp4').selection, startMs: 500, endMs: 100 },
    }),
  );
  assert.match(badWindow.notes[0] ?? '', /采样窗口为空/u);

  const probeMissing = await new FfmpegFrameExtractor(
    ffmpegOptions({ locator: locatorOf('/opt/bin/ffmpeg'), probe: probePortOf(undefined) }),
  ).extract(requestOf('/tmp/x.mp4'));
  assert.match(probeMissing.notes[0] ?? '', /无法确定视频时长/u);
});

test('FfmpegFrameExtractor：png 输出按 showinfo 时间戳交付，并读取图片尺寸', async () => {
  const seen: MediaProcessRequest[] = [];
  const stderr = [
    '[info] n:   0 pts:      0 pts_time:0.000',
    '[info] n:   1 pts:   500 pts_time:0.500',
  ].join('\n');
  const extractor = new FfmpegFrameExtractor(
    ffmpegOptions({
      runner: runnerOf(
        outcomeOf({ stdout: Buffer.concat([PNG_1X1, PNG_1X1]), stderr }),
        seen,
      ),
    }),
  );
  const result = await extractor.extract(
    requestOf('/tmp/x.mp4', {
      probe: probeOf({ durationMs: 1_000 }),
      selection: { ...requestOf('/tmp/x.mp4').selection, maxFrames: 2, startMs: 0 },
    }),
  );
  assert.equal(result.frames.length, 2);
  assert.equal(result.frames[0]?.width, 1);
  assert.equal(result.frames[1]?.timestampMs, 500);
  assert.match(result.notes.join('\n'), /采样窗口/u);
  const args = seen[0]?.args ?? [];
  assert.ok(args.includes('-vf'));
  assert.ok(args.includes('image2pipe'));
  assert.ok(args.includes('-t'));
});

test('FfmpegFrameExtractor：场景策略 / jpeg 输出 / 起止参数与时间戳补算', async () => {
  const seen: MediaProcessRequest[] = [];
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
  const extractor = new FfmpegFrameExtractor(
    ffmpegOptions({
      runner: runnerOf(outcomeOf({ stdout: jpeg }), seen),
      videoFormat: 'jpeg',
    }),
  );
  const result = await extractor.extract(
    requestOf('/tmp/x.mp4', {
      probe: probeOf({ durationMs: 2_000 }),
      selection: {
        ...requestOf('/tmp/x.mp4').selection,
        strategy: 'scene',
        maxFrames: 2,
        startMs: 500,
      },
    }),
  );
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0]?.mediaType, 'image/jpeg');
  assert.equal(result.frames[0]?.width, 0);
  assert.equal(result.frames[0]?.timestampMs, 500);
  const args = seen[0]?.args ?? [];
  assert.ok(args.includes('-ss'));
  assert.ok(args.includes('-q:v'));
  assert.ok(args.includes('mjpeg'));
  const filter = args[args.indexOf('-vf') + 1] ?? '';
  assert.match(filter, /gt\(scene/u);
});

test('FfmpegFrameExtractor：启动失败 / 超时 / 空产物 / 截断 / 单帧超限', async () => {
  const spawnFailed = await new FfmpegFrameExtractor(
    ffmpegOptions({ runner: runnerOf(outcomeOf({ spawnError: 'ENOENT' })) }),
  ).extract(requestOf('/tmp/x.mp4', { selection: { ...requestOf('/tmp/x.mp4').selection, endMs: 1_000 } }));
  assert.match(spawnFailed.notes[0] ?? '', /启动失败/u);

  const timedOut = await new FfmpegFrameExtractor(
    ffmpegOptions({ runner: runnerOf(outcomeOf({ timedOut: true, exitCode: null })) }),
  ).extract(requestOf('/tmp/x.mp4', { selection: { ...requestOf('/tmp/x.mp4').selection, endMs: 1_000 } }));
  assert.match(timedOut.notes[0] ?? '', /未完成，已被终止/u);

  const empty = await new FfmpegFrameExtractor(
    ffmpegOptions({
      runner: runnerOf(
        outcomeOf({ exitCode: 1, stderr: 'foo\nInvalid data found when processing input\n' }),
      ),
    }),
  ).extract(requestOf('/tmp/x.mp4', { selection: { ...requestOf('/tmp/x.mp4').selection, endMs: 1_000 } }));
  assert.match(empty.notes.join('\n'), /未产出任何帧/u);
  assert.match(empty.notes.join('\n'), /Invalid data/u);

  const truncated = await new FfmpegFrameExtractor(
    ffmpegOptions({ runner: runnerOf(outcomeOf({ stdout: PNG_1X1, truncated: true })) }),
  ).extract(requestOf('/tmp/x.mp4', { selection: { ...requestOf('/tmp/x.mp4').selection, endMs: 1_000 } }));
  assert.match(truncated.notes.join('\n'), /输出超过上层缓冲上限/u);
  assert.equal(truncated.truncated, true);

  const tooHeavy = await new FfmpegFrameExtractor(
    ffmpegOptions({ runner: runnerOf(outcomeOf({ stdout: PNG_1X1 })) }),
  ).extract(
    requestOf('/tmp/x.mp4', {
      selection: { ...requestOf('/tmp/x.mp4').selection, endMs: 1_000, maxFrameBytes: 1 },
    }),
  );
  assert.equal(tooHeavy.frames.length, 0);
  assert.match(tooHeavy.notes.join('\n'), /超过单帧上限/u);

  const budgetTrimmed = await new FfmpegFrameExtractor(
    ffmpegOptions({ runner: runnerOf(outcomeOf({ stdout: Buffer.concat([PNG_1X1, PNG_1X1]) })) }),
  ).extract(
    requestOf('/tmp/x.mp4', {
      probe: probeOf({ durationMs: 1_000 }),
      selection: {
        ...requestOf('/tmp/x.mp4').selection,
        endMs: 1_000,
        maxFrames: 2,
        maxTotalBytes: 10,
      },
    }),
  );
  assert.equal(budgetTrimmed.frames.length, 1);
  assert.match(budgetTrimmed.notes.join('\n'), /总字节超出上限/u);
});

// ------------------------------- FfmpegLocator ----------------------------------

/** 构造一个「按命令返回版本输出」的执行器：命令 → stdout/stderr/退出码。 */
const versionRunner = (answers: Readonly<Record<string, MediaProcessOutcome>>): MediaProcessRunner => ({
  run: async (request: MediaProcessRequest) =>
    answers[request.command] ?? outcomeOf({ exitCode: 127, stderr: 'not found' }),
});

const locatorOptions = (
  overrides: {
    readonly configuredFfmpegPath?: string | undefined;
    readonly configuredFfprobePath?: string | undefined;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly resolve?: (name: string) => string | undefined;
    readonly runner?: MediaProcessRunner;
  } = {},
) => ({
  configuredFfmpegPath: overrides.configuredFfmpegPath,
  configuredFfprobePath: overrides.configuredFfprobePath,
  env: overrides.env ?? {},
  resolver: { resolve: overrides.resolve ?? (() => undefined) } as unknown as PathBinaryResolver,
  runner:
    overrides.runner ??
    versionRunner({
      '/opt/bin/ffmpeg': outcomeOf({ stdout: Buffer.from('ffmpeg version 7.1-static') }),
      '/opt/bin/ffmpeg.exe': outcomeOf({ stdout: Buffer.from('ffmpeg version 7.1-static') }),
      '/opt/bin/ffprobe': outcomeOf({ stdout: Buffer.from('ffprobe version 7.1-static') }),
      '/opt/bin/ffprobe.exe': outcomeOf({ stdout: Buffer.from('ffprobe version 7.1-static') }),
    }),
  verifyTimeoutMs: 1_000,
});

test('FfmpegLocator：配置错误不静默回落；PATH 与环境变量依次尝试', async () => {
  const { FfmpegLocator } = await import('../../../src/kernel/adapters/media/ffmpegLocator.ts');

  const badConfigured = new FfmpegLocator(
    locatorOptions({
      configuredFfmpegPath: '/broken/ffmpeg',
      resolve: () => '/opt/bin/ffmpeg',
    }),
  ).locate();
  const bad = await badConfigured;
  assert.equal(bad.ffmpegPath, undefined);
  assert.match(bad.reason, /配置的 ffmpeg 路径不可用/u);

  const emptyConfigured = await new FfmpegLocator(
    locatorOptions({ configuredFfmpegPath: '' }),
  ).locate();
  assert.match(emptyConfigured.reason, /配置的 ffmpeg 路径不可用/u);

  const missing = await new FfmpegLocator(locatorOptions()).locate();
  assert.match(missing.reason, /未找到本机 ffmpeg/u);

  const found = await new FfmpegLocator(
    locatorOptions({ resolve: (name) => (name === 'ffmpeg' ? '/opt/bin/ffmpeg' : undefined) }),
  ).locate();
  assert.equal(found.ffmpegPath, '/opt/bin/ffmpeg');
  assert.equal(found.version, '7.1-static');
  // 同目录兜底探测的候选名由 `join(dirname, 'ffprobe')` 生成——win32 下 join 产生反斜杠
  // （`\opt\bin\ffprobe`），不命中答案表 → undefined；POSIX 下是 `/opt/bin/ffprobe`，
  // 命中答案表 → 定位成功。两种平台口径分别钉住。
  if (process.platform === 'win32') {
    assert.equal(found.ffprobePath, undefined);
    assert.match(found.reason, /未找到 ffprobe/u);
  } else {
    assert.equal(found.ffprobePath, '/opt/bin/ffprobe');
    assert.match(found.reason, /ffprobe：\/opt\/bin\/ffprobe/u);
  }

  const envProbe = await new FfmpegLocator(
    locatorOptions({
      configuredFfmpegPath: '/opt/bin/ffmpeg',
      env: { ATTESTKERN_FFPROBE_PATH: '/opt/bin/ffprobe' },
    }),
  ).locate();
  assert.equal(envProbe.ffprobePath, '/opt/bin/ffprobe');
  assert.match(envProbe.reason, /ffprobe：/u);

  const badProbe = await new FfmpegLocator(
    locatorOptions({
      configuredFfmpegPath: '/opt/bin/ffmpeg',
      configuredFfprobePath: '/broken/ffprobe',
    }),
  ).locate();
  assert.equal(badProbe.ffprobePath, undefined);

  const configuredProbe = await new FfmpegLocator(
    locatorOptions({
      configuredFfmpegPath: '/opt/bin/ffmpeg',
      configuredFfprobePath: '/opt/bin/ffprobe',
    }),
  ).locate();
  assert.equal(configuredProbe.ffprobePath, '/opt/bin/ffprobe');

  const siblingRunner: MediaProcessRunner = {
    run: async (request) =>
      request.command.toLowerCase().includes('ffprobe')
        ? outcomeOf({ stdout: Buffer.from('ffprobe version 7.1-static') })
        : outcomeOf({ stdout: Buffer.from('ffmpeg version 7.1-static') }),
  };
  const sibling = await new FfmpegLocator(
    locatorOptions({
      configuredFfmpegPath: '/opt/bin/ffmpeg.exe',
      runner: siblingRunner,
    }),
  ).locate();
  assert.ok((sibling.ffprobePath ?? '').toLowerCase().endsWith('ffprobe.exe'));
});

test('FfmpegLocator：定位结果按 TTL 缓存，过期后重新验证', async () => {
  const { FfmpegLocator } = await import('../../../src/kernel/adapters/media/ffmpegLocator.ts');
  const seen: string[] = [];
  const runner: MediaProcessRunner = {
    run: async (request) => {
      seen.push(request.command);
      return commandOutcome(request.command);
    },
  };
  const commandOutcome = (command: string): MediaProcessOutcome =>
    command.endsWith('ffmpeg') || command.endsWith('ffmpeg.exe')
      ? outcomeOf({ stdout: Buffer.from('ffmpeg version 7.1-static') })
      : outcomeOf({ stdout: Buffer.from('ffprobe version 7.1-static') });
  const locator = new FfmpegLocator(
    locatorOptions({
      configuredFfmpegPath: '/opt/bin/ffmpeg',
      configuredFfprobePath: '/opt/bin/ffprobe',
      runner,
    }),
  );
  const now = Date.now();
  const spy = vi.spyOn(Date, 'now');
  spy.mockReturnValue(now);
  await locator.locate();
  await locator.locate();
  assert.equal(seen.length, 2);
  spy.mockReturnValue(now + 300_001);
  await locator.locate();
  assert.equal(seen.length, 4);
});

// ------------------------------ 探测实现 / 探测链 ------------------------------

test('MediaProbeChain：取第一个有时长的结果，否则回退部分结果', async () => {
  const partial: MediaProbeInfo = probeOf({ durationMs: undefined, width: 640 });
  const full: MediaProbeInfo = probeOf({ durationMs: 2_000 });
  const chain = new MediaProbeChain([
    { name: 'a', probe: async () => undefined },
    { name: 'b', probe: async () => partial },
    { name: 'c', probe: async () => full },
  ]);
  assert.equal(chain.name, 'probe-chain');
  const result = await chain.probe('/tmp/x.mp4');
  assert.equal(result?.durationMs, 2_000);

  const partialOnly = new MediaProbeChain([
    { name: 'a', probe: async () => partial },
    { name: 'b', probe: async () => undefined },
  ]);
  assert.equal((await partialOnly.probe('/tmp/x.mp4'))?.width, 640);

  const none = new MediaProbeChain([{ name: 'a', probe: async () => undefined }]);
  assert.equal(await none.probe('/tmp/x.mp4'), undefined);
});

test('FfprobeMediaProbe：无 ffprobe / 失败状态 / 非法 JSON / 正常结果', async () => {
  const locator = (ffprobePath: string | undefined): FfmpegLocator =>
    ({ locate: async () => ({ ffmpegPath: undefined, ffprobePath, version: undefined, reason: '' }) }) as unknown as FfmpegLocator;
  const emptyLocator = locator(undefined);
  assert.equal(
    await new FfprobeMediaProbe(emptyLocator, runnerOf(outcomeOf())).probe('/tmp/x.mp4'),
    undefined,
  );

  const validJson = JSON.stringify({
    streams: [{ codec_type: 'video', codec_name: 'h264', width: 640, height: 360, avg_frame_rate: '25/1', nb_frames: '50' }],
    format: { format_name: 'mov,mp4', duration: '2.000000' },
  });
  const ok = await new FfprobeMediaProbe(
    locator('/opt/bin/ffprobe'),
    runnerOf(outcomeOf({ stdout: Buffer.from(validJson) })),
  ).probe('/tmp/x.mp4', new AbortController().signal);
  assert.equal(ok?.durationMs, 2_000);
  assert.equal(ok?.width, 640);
  assert.equal(ok?.frameCount, 50);

  for (const outcome of [
    outcomeOf({ spawnError: 'ENOENT' }),
    outcomeOf({ timedOut: true }),
    outcomeOf({ exitCode: 1 }),
    outcomeOf({ stdout: Buffer.from('not json') }),
    outcomeOf({ stdout: Buffer.from('{"streams":[]}') }),
  ]) {
    assert.equal(
      await new FfprobeMediaProbe(locator('/opt/bin/ffprobe'), runnerOf(outcome)).probe('/tmp/x.mp4'),
      undefined,
    );
  }
});

test('FfmpegStderrMediaProbe：无 ffmpeg / 失败 / 无法解析 / 正常结果', async () => {
  const locator = (ffmpegPath: string | undefined): FfmpegLocator =>
    ({ locate: async () => ({ ffmpegPath, ffprobePath: undefined, version: undefined, reason: '' }) }) as unknown as FfmpegLocator;
  const probe = new FfmpegStderrMediaProbe(locator('/opt/bin/ffmpeg'), runnerOf(outcomeOf()));
  assert.equal(probe.name, 'ffmpeg-stderr');
  assert.equal(
    await new FfmpegStderrMediaProbe(locator(undefined), runnerOf(outcomeOf())).probe('/tmp/x.mp4'),
    undefined,
  );
  assert.equal(await probe.probe('/tmp/x.mp4'), undefined);
  assert.equal(
    await new FfmpegStderrMediaProbe(
      locator('/opt/bin/ffmpeg'),
      runnerOf(outcomeOf({ spawnError: 'ENOENT' })),
    ).probe('/tmp/x.mp4'),
    undefined,
  );
  assert.equal(
    await new FfmpegStderrMediaProbe(
      locator('/opt/bin/ffmpeg'),
      runnerOf(outcomeOf({ timedOut: true })),
    ).probe('/tmp/x.mp4'),
    undefined,
  );

  const stderr = [
    "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'x.mp4':",
    '  Duration: 00:00:02.30, start: 0.000000, bitrate: 100 kb/s',
    '  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 640x360, 25 fps, 25 tbr',
  ].join('\n');
  const facts = await new FfmpegStderrMediaProbe(
    locator('/opt/bin/ffmpeg'),
    runnerOf(outcomeOf({ exitCode: 1, stderr })),
  ).probe('/tmp/x.mp4', new AbortController().signal);
  assert.equal(facts?.container, 'mov,mp4,m4a,3gp,3g2,mj2');
  assert.equal(facts?.codec, 'h264');
  assert.equal(facts?.width, 640);
  assert.equal(facts?.height, 360);
  assert.equal(facts?.durationMs, 2_300);
  assert.equal(facts?.frameRate, 25);
});

// --------------------------- RoutingFrameExtractor ---------------------------

test('RoutingFrameExtractor：按大类分发；无人支持时给出可行动文案', async () => {
  const called: string[] = [];
  const gifExtractor = {
    name: 'gif',
    supports: (kind: string) => kind === 'gif',
    extract: async () => {
      called.push('gif');
      return { frames: [], probe: probeOf({ kind: 'gif' }), notes: ['ok'], truncated: false };
    },
  };
  const router = new RoutingFrameExtractor([gifExtractor as unknown as MediaFrameExtractor]);
  assert.equal(router.name, 'media-router');
  assert.equal(router.supports('gif'), true);
  assert.equal(router.supports('video'), false);
  const delegated = await router.extract(requestOf('/tmp/a.gif', { probe: probeOf({ kind: 'gif', container: 'gif' }) }));
  assert.deepEqual(delegated.notes, ['ok']);
  assert.deepEqual(called, ['gif']);

  const image = await router.extract(
    requestOf('/tmp/a.png', { probe: probeOf({ kind: 'image', container: 'png' }) }),
  );
  assert.match(image.notes[0] ?? '', /view_image/u);
  const unknown = await router.extract(
    requestOf('/tmp/a.bin', { probe: probeOf({ kind: 'unknown', container: 'bin' }) }),
  );
  assert.match(unknown.notes[0] ?? '', /无法识别的媒体格式/u);
  assert.match(RoutingFrameExtractor.explain('video', 'mp4'), /常见视频容器/u);
});

// --------------------------- PathBinaryResolver ---------------------------

test('PathBinaryResolver：显式路径 / 目录后缀搜索 / forEnvironment', () => {
  const exists = (candidates: readonly string[]) => (candidate: string) => candidates.includes(candidate);
  const direct = new PathBinaryResolver({
    directories: [],
    suffixes: [''],
    exists: exists(['/opt/bin/ffmpeg']),
  });
  assert.equal(direct.resolve('/opt/bin/ffmpeg'), '/opt/bin/ffmpeg');
  assert.equal(direct.resolve('/opt/bin/missing'), undefined);

  const toolDir = join(makeTempDir(), 'bin');
  const windowsStyle = new PathBinaryResolver({
    directories: ['C:/tools', toolDir],
    suffixes: ['.exe', '.cmd', ''],
    exists: exists([join(toolDir, 'ffmpeg.cmd')]),
  });
  assert.equal(windowsStyle.resolve('ffmpeg'), join(toolDir, 'ffmpeg.cmd'));
  assert.equal(windowsStyle.resolve('ffprobe'), undefined);

  const fromEnv = PathBinaryResolver.forEnvironment({ PATH: '/opt/bin' }, ['/extra']);
  assert.equal(typeof fromEnv.resolve('definitely-not-a-real-binary-xyz'), 'undefined');

  const withSeparator = new PathBinaryResolver({
    directories: [],
    suffixes: [''],
    exists: () => false,
  });
  assert.equal(withSeparator.resolve('relative/thing'), undefined);
});

// --------------------------- BoundedMediaProcessRunner ---------------------------

const pendingOutcome = (): { readonly promise: Promise<MediaProcessOutcome>; readonly resolve: (value: MediaProcessOutcome) => void } => {
  let release: ((value: MediaProcessOutcome) => void) | undefined;
  const promise = new Promise<MediaProcessOutcome>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: (value) => release?.(value) };
};

test('BoundedMediaProcessRunner：并发超限排队，异常兜底为 spawnError', async () => {
  const gates = [pendingOutcome(), pendingOutcome()];
  let calls = 0;
  const inner: MediaProcessRunner = {
    run: async () => {
      const gate = gates[calls];
      calls += 1;
      return gate === undefined ? outcomeOf() : gate.promise;
    },
  };
  const runner = new BoundedMediaProcessRunner(inner, 1);
  const first = runner.run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 1_000,
    maxOutputBytes: 1_024,
  });
  const second = runner.run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 1_000,
    maxOutputBytes: 1_024,
  });
  await Promise.resolve();
  assert.equal(calls, 1);
  gates[0]?.resolve(outcomeOf({ exitCode: 0 }));
  assert.equal((await first).exitCode, 0);
  await Promise.resolve();
  assert.equal(calls, 2);
  gates[1]?.resolve(outcomeOf({ exitCode: 7 }));
  assert.equal((await second).exitCode, 7);

  const throwing = new BoundedMediaProcessRunner({
    run: async () => {
      throw new Error('boom');
    },
  });
  const failed = await throwing.run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 1_000,
    maxOutputBytes: 1_024,
  });
  assert.match(failed.spawnError ?? '', /boom/u);

  const syncThrow = new BoundedMediaProcessRunner({
    run: () => {
      throw 'plain-string';
    },
  } as unknown as MediaProcessRunner);
  const failedString = await syncThrow.run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 1_000,
    maxOutputBytes: 1_024,
  });
  assert.match(failedString.spawnError ?? '', /plain-string/u);
});

// --------------------------- SpawnMediaProcessRunner ---------------------------

interface FakeChild {
  readonly child: SpawnedMediaChild;
  readonly stdout: PassThrough;
  readonly stderr: PassThrough;
  readonly emitter: EventEmitter;
  readonly kills: (NodeJS.Signals | undefined)[];
}

const makeFakeChild = (): FakeChild => {
  const emitter = new EventEmitter();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const kills: (NodeJS.Signals | undefined)[] = [];
  const child = {
    stdout,
    stderr,
    on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
    kill: (signal?: NodeJS.Signals) => {
      kills.push(signal);
    },
  } as unknown as SpawnedMediaChild;
  return { child, stdout, stderr, emitter, kills };
};

test('SpawnMediaProcessRunner：正常 close / error / 超时 / 取消 / 截断', async () => {
  const normal = makeFakeChild();
  const runner = new SpawnMediaProcessRunner(() => normal.child);
  const running = runner.run({
    command: 'ffmpeg',
    args: ['-version'],
    timeoutMs: 1_000,
    maxOutputBytes: 3,
  });
  normal.stdout.write(Buffer.from('abcd'));
  normal.stderr.write(Buffer.from('warn'));
  normal.emitter.emit('close', 0);
  const done = await running;
  assert.equal(done.exitCode, 0);
  assert.equal(done.stdout.toString(), 'abc');
  assert.equal(done.truncated, true);
  assert.equal(done.stderr, 'warn');

  const failing = makeFakeChild();
  const errored = new SpawnMediaProcessRunner(() => failing.child).run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 1_000,
    maxOutputBytes: 10,
  });
  failing.emitter.emit('error', new Error('ENOENT'));
  assert.match((await errored).spawnError ?? '', /ENOENT/u);

  const timeout = makeFakeChild();
  const timedOut = new SpawnMediaProcessRunner(() => timeout.child).run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 5,
    maxOutputBytes: 10,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(timeout.kills, [undefined]);
  timeout.emitter.emit('close', null);
  assert.equal((await timedOut).timedOut, true);

  const aborting = makeFakeChild();
  const controller = new AbortController();
  const aborted = new SpawnMediaProcessRunner(() => aborting.child).run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 1_000,
    maxOutputBytes: 10,
    signal: controller.signal,
  });
  controller.abort();
  await new Promise((resolve) => setTimeout(resolve, 10));
  aborting.emitter.emit('close', null);
  const abortedOutcome = await aborted;
  assert.equal(abortedOutcome.timedOut, false);
  assert.deepEqual(aborting.kills, [undefined]);

  const stderrHeavy = makeFakeChild();
  const heavy = new SpawnMediaProcessRunner(() => stderrHeavy.child).run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 1_000,
    maxOutputBytes: 10,
  });
  stderrHeavy.stderr.write(Buffer.alloc(256 * 1024 + 10, 0x41));
  stderrHeavy.stderr.write(Buffer.from('tail'));
  stderrHeavy.emitter.emit('close', 0);
  assert.equal((await heavy).stderr.length, 256 * 1024);
});

test('SpawnMediaProcessRunner：取消后进程不配合时按 SIGKILL 兜底并强制结算', async () => {
  const stubborn = makeFakeChild();
  const controller = new AbortController();
  const aborted = new SpawnMediaProcessRunner(() => stubborn.child).run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 60_000,
    maxOutputBytes: 10,
    signal: controller.signal,
  });
  controller.abort();
  const outcome = await aborted;
  assert.equal(outcome.aborted, true);
  assert.equal(outcome.timedOut, false);
  assert.deepEqual(stubborn.kills, [undefined, 'SIGKILL']);
}, 15_000);

// ------------------------------ SharpImageResizer ------------------------------

/** 生成噪声 RGBA（可压缩性低，用于制造「超预算后需要重编码」的真实字节量）。 */
const noiseRgba = (width: number, height: number): Uint8Array => {
  const rgba = new Uint8Array(width * height * 4);
  let seed = 123456789;
  for (let index = 0; index < rgba.length; index += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    rgba[index] = seed % 256;
  }
  return rgba;
};

test('SharpImageResizer：可用性、未超限原样返回、超限重编码与格式转换', async () => {
  const { SharpImageResizer } = await import('../../../src/kernel/adapters/media/sharpImageResizer.ts');
  const resizer = new SharpImageResizer();
  assert.equal(resizer.name, 'sharp-resizer');
  assert.equal(await resizer.available(), true);

  const small = await resizer.resize({
    bytes: PNG_1X1,
    mediaType: 'image/png',
    maxBytes: 1024 * 1024,
    maxDimension: 4096,
  });
  assert.equal(small?.resized, false);
  assert.equal(small?.width, 1);

  const noisy300 = PngEncoder.encode({ rgba: noiseRgba(300, 300), width: 300, height: 300 });
  const reencoded = await resizer.resize({
    bytes: noisy300,
    mediaType: 'image/png',
    maxBytes: 1024 * 1024,
    maxDimension: 200,
  });
  assert.equal(reencoded?.resized, true);
  assert.ok((reencoded?.width ?? 0) <= 200);

  const asJpeg = await resizer.resize({
    bytes: noisy300,
    mediaType: 'image/png',
    maxBytes: 1024 * 1024,
    maxDimension: 200,
    preferFormat: 'jpeg',
  });
  assert.equal(asJpeg?.mediaType, 'image/jpeg');
  assert.equal(asJpeg?.resized, true);

  const asPng = await resizer.resize({
    bytes: noisy300,
    mediaType: 'image/png',
    maxBytes: 1024 * 1024,
    maxDimension: 200,
    preferFormat: 'png',
  });
  assert.equal(asPng?.mediaType, 'image/png');
});

test('SharpImageResizer：矢量图 / 无法解码 / 缩无可缩一律返回 undefined', async () => {
  const { SharpImageResizer } = await import('../../../src/kernel/adapters/media/sharpImageResizer.ts');
  const resizer = new SharpImageResizer();
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>',
    'utf8',
  );
  assert.equal(
    await resizer.resize({ bytes: svg, mediaType: 'image/svg+xml', maxBytes: 1, maxDimension: 40 }),
    undefined,
  );
  assert.equal(
    await resizer.resize({
      bytes: Buffer.from('definitely not an image'),
      mediaType: 'image/png',
      maxBytes: 10,
      maxDimension: 10,
    }),
    undefined,
  );
  const noisy = PngEncoder.encode({ rgba: noiseRgba(300, 300), width: 300, height: 300 });
  assert.equal(
    await resizer.resize({
      bytes: noisy,
      mediaType: 'image/png',
      maxBytes: 10,
      maxDimension: 300,
    }),
    undefined,
  );
});
