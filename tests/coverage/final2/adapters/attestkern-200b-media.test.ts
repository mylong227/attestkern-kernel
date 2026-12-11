/**
 * cov-200b / media 残余缺口：探针合并、ffprobe/stderr 兜底、PATH 解析与缩放循环的边角。
 *
 * 判据口径：定位器 / 执行器 / 探测端口全部注入假件，不 spawn 真实 ffmpeg / ffprobe；
 * PATH 解析用临时目录 + 平台桩（POSIX 后缀在本机不可达，按 `process.platform` 桩取证）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, vi } from 'vitest';

import type { FrameExtractionRequest } from '../../../../src/contracts/ports/media/frameExtractor/frameExtractionRequest.ts';
import type { MediaProbePort } from '../../../../src/contracts/ports/media/mediaProbe/mediaProbePort.ts';
import type { MediaProbeInfo } from '../../../../src/contracts/ports/media/mediaTypes/mediaProbeInfo.ts';
import { FfmpegStderrParser } from '../../../../src/kernel/media/ffmpegStderrParser.ts';
import { FfmpegFrameExtractor } from '../../../../src/kernel/adapters/media/ffmpegFrameExtractor.ts';
import { FfmpegLocator } from '../../../../src/kernel/adapters/media/ffmpegLocator.ts';
import { FfmpegStderrMediaProbe } from '../../../../src/kernel/adapters/media/ffmpegStderrMediaProbe.ts';
import { FfprobeMediaProbe } from '../../../../src/kernel/adapters/media/ffprobeMediaProbe.ts';
import type {
  MediaProcessOutcome,
  MediaProcessRequest,
  MediaProcessRunner,
} from '../../../../src/kernel/adapters/media/mediaProcessRunner.ts';
import { PathBinaryResolver } from '../../../../src/kernel/adapters/media/pathBinaryResolver.ts';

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
  selection: Partial<FrameExtractionRequest['selection']> = {},
  overrides: Partial<FrameExtractionRequest> = {},
): FrameExtractionRequest => ({
  absolutePath: '/tmp/x.mp4',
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
    ...selection,
  },
  timeoutMs: 5_000,
  ...overrides,
});

const locatorOf = (ffmpegPath: string | undefined, ffprobePath: string | undefined): FfmpegLocator =>
  ({
    locate: async () => ({ ffmpegPath, ffprobePath, version: undefined, reason: 'test' }),
  }) as unknown as FfmpegLocator;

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

test('FfmpegFrameExtractor：探测结果与嗅探结果双向互补（probed 字段齐全 / 全缺）', async () => {
  const reliedOnSniffed = await new FfmpegFrameExtractor({
    locator: locatorOf('/opt/bin/ffmpeg', undefined),
    runner: runnerOf(outcomeOf({ exitCode: 1, stderr: 'plain failure line\n' })),
    probe: probePortOf(
      probeOf({
        container: undefined,
        codec: undefined,
        width: undefined,
        height: undefined,
        frameCount: undefined,
        frameRate: undefined,
        durationMs: 1_000,
      } as never),
    ),
    videoFormat: 'png',
    jpegQuality: 3,
  }).extract(
    requestOf(undefined, {
      probe: probeOf({ container: 'sniffed', codec: 'h264', width: 2, height: 2, frameCount: 1, frameRate: 1 }),
    }),
  );
  assert.equal(reliedOnSniffed.probe.container, 'sniffed');
  assert.equal(reliedOnSniffed.probe.codec, 'h264');
  assert.equal(reliedOnSniffed.probe.width, 2);
  assert.match(reliedOnSniffed.notes.join('\n'), /未产出任何帧（退出码 1）/u);
  assert.doesNotMatch(reliedOnSniffed.notes.join('\n'), /（退出码 1）：/u);

  const reliedOnProbed = await new FfmpegFrameExtractor({
    locator: locatorOf('/opt/bin/ffmpeg', undefined),
    runner: runnerOf(outcomeOf({ exitCode: 1, stderr: 'plain failure line\n' })),
    probe: probePortOf(
      probeOf({ container: 'matroska', codec: 'vp9', width: 6, height: 4, frameCount: 12, frameRate: 30, durationMs: 1_000 }),
    ),
    videoFormat: 'png',
    jpegQuality: 3,
  }).extract(
    requestOf(undefined, {
      probe: probeOf({ container: 'sniffed', codec: 'h264', width: 2, height: 2, frameCount: 1, frameRate: 1 }),
    }),
  );
  assert.equal(reliedOnProbed.probe.container, 'matroska');
  assert.equal(reliedOnProbed.probe.codec, 'vp9');
  assert.equal(reliedOnProbed.probe.width, 6);
  assert.equal(reliedOnProbed.probe.height, 4);
  assert.equal(reliedOnProbed.probe.frameCount, 12);
  assert.equal(reliedOnProbed.probe.frameRate, 30);

  const neitherDuration = await new FfmpegFrameExtractor({
    locator: locatorOf('/opt/bin/ffmpeg', undefined),
    runner: runnerOf(outcomeOf()),
    probe: probePortOf(probeOf({ container: 'probed-only', durationMs: undefined })),
    videoFormat: 'png',
    jpegQuality: 3,
  }).extract(requestOf());
  assert.equal(neitherDuration.probe.container, 'probed-only');
  assert.equal(neitherDuration.probe.durationMs, undefined);
  assert.match(neitherDuration.notes[0] ?? '', /无法确定视频时长/u);
});

test('FfmpegFrameExtractor：空窗口且源时长未知时按「未知」如实说明', async () => {
  const result = await new FfmpegFrameExtractor({
    locator: locatorOf('/opt/bin/ffmpeg', undefined),
    runner: runnerOf(outcomeOf()),
    probe: probePortOf(undefined),
    videoFormat: 'png',
    jpegQuality: 3,
  }).extract(requestOf({ startMs: 500, endMs: 100 }));

  assert.equal(result.frames.length, 0);
  assert.match(result.notes[0] ?? '', /采样窗口为空/u);
  assert.match(result.notes[0] ?? '', /源时长 未知/u);
});

test('FfmpegFrameExtractor：取消信号透传到执行器请求', async () => {
  const seen: MediaProcessRequest[] = [];
  const controller = new AbortController();
  await new FfmpegFrameExtractor({
    locator: locatorOf('/opt/bin/ffmpeg', undefined),
    runner: runnerOf(outcomeOf({ exitCode: 1 }), seen),
    probe: probePortOf(undefined),
    videoFormat: 'png',
    jpegQuality: 3,
  }).extract(requestOf({ endMs: 1_000 }, { signal: controller.signal }));

  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.signal, controller.signal);
});

test('FfmpegLocator：解析器给出候选但验证失败时按未找到处理', async () => {
  const locator = new FfmpegLocator({
    configuredFfmpegPath: undefined,
    configuredFfprobePath: undefined,
    env: {},
    resolver: { resolve: () => '/broken/ffmpeg' } as unknown as PathBinaryResolver,
    runner: runnerOf(outcomeOf({ stdout: Buffer.from('not a media tool'), exitCode: 0 })),
    verifyTimeoutMs: 100,
  });

  const location = await locator.locate();
  assert.equal(location.ffmpegPath, undefined);
  assert.match(location.reason, /未找到本机 ffmpeg/u);
});

test('FfmpegStderrMediaProbe：解析器给不出容器名时落 unknown', async () => {
  const parseSpy = vi.spyOn(FfmpegStderrParser, 'parse').mockReturnValueOnce({
    container: undefined,
    codec: 'h264',
    width: 2,
    height: 2,
    durationMs: 1_000,
    frameCount: undefined,
    frameRate: 30,
  });
  try {
    const probe = new FfmpegStderrMediaProbe(
      locatorOf('/opt/bin/ffmpeg', undefined),
      runnerOf(outcomeOf({ stderr: 'Input #0, , from x' })),
    );
    const info = await probe.probe('/tmp/x.mp4');
    assert.equal(info?.container, 'unknown');
    assert.equal(info?.codec, 'h264');
  } finally {
    parseSpy.mockRestore();
  }
});

test('FfprobeMediaProbe：JSON 无 format 段时容器名落 unknown', async () => {
  const json = JSON.stringify({
    streams: [{ codec_type: 'video', codec_name: 'h264', width: 2, height: 2 }],
  });
  const probe = new FfprobeMediaProbe(
    locatorOf('/opt/bin/ffmpeg', '/opt/bin/ffprobe'),
    runnerOf(outcomeOf({ stdout: Buffer.from(json) })),
  );

  const info = await probe.probe('/tmp/x.mp4');
  assert.equal(info?.container, 'unknown');
  assert.equal(info?.codec, 'h264');
});

test('PathBinaryResolver：空 env 不产生目录；非 win32 走无后缀搜索', () => {
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-path-'));
  try {
    assert.equal(PathBinaryResolver.forEnvironment({}, []).resolve('ffmpeg'), undefined);

    writeFileSync(join(directory, 'ffmpeg'), '');
    const resolver = PathBinaryResolver.forEnvironment(
      { PATH: `${directory}${delimiter}` },
      [],
    );
    assert.equal(resolver.resolve('ffmpeg'), join(directory, 'ffmpeg'));
    assert.equal(resolver.resolve('ffprobe'), undefined);
  } finally {
    platformSpy.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
