/**
 * wave5 sweep：媒体域——ffprobe JSON 解析、GIF 场景采样、sharp 缩放（工厂桩）、
 * 媒体子进程执行（注入替身进程，绝不真 spawn）。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test, vi } from 'vitest';

import { SpawnMediaProcessRunner } from '../../../../src/kernel/adapters/media/spawnMediaProcessRunner.ts';
import { FrameSceneSelector } from '../../../../src/kernel/media/frameSceneSelector.ts';
import { FfprobeJsonParser } from '../../../../src/kernel/media/ffprobeJsonParser.ts';
import type { GifDecodedFrame } from '../../../../src/contracts/ports/media/gifDecodedFrame.ts';
import type { SpawnedMediaChild } from '../../../../src/kernel/adapters/media/spawnMediaProcessRunner/spawnedMediaChild.ts';
import type { ImageResizeRequest } from '../../../../src/contracts/ports/media/imageResizer/imageResizeRequest.ts';

/** sharp 管线替身：可编排 metadata / 多次 toBuffer 输出。 */
class FakePipeline {
  public readonly metadataResult: { readonly width?: number; readonly height?: number; readonly format?: string };
  public readonly outputs: { readonly data: Buffer; readonly info: { readonly format: string; readonly width: number; readonly height: number } }[];
  public index = 0;

  public constructor(
    metadata: { readonly width?: number; readonly height?: number; readonly format?: string },
    outputs: { readonly data: Buffer; readonly info: { readonly format: string; readonly width: number; readonly height: number } }[],
  ) {
    this.metadataResult = metadata;
    this.outputs = outputs;
  }

  public async metadata(): Promise<typeof this.metadataResult> {
    return this.metadataResult;
  }

  public rotate(): this {
    return this;
  }

  public resize(): this {
    return this;
  }

  public jpeg(): this {
    return this;
  }

  public png(): this {
    return this;
  }

  public async toBuffer(): Promise<(typeof this.outputs)[number]> {
    const output = this.outputs[Math.min(this.index, this.outputs.length - 1)];
    this.index += 1;
    return output as (typeof this.outputs)[number];
  }
}

/** sharp 工厂替身：按字节首个字节选择预置管线。 */
class FakeSharp {
  public static pipelines: FakePipeline[] = [];
  public static throwOnCall = false;

  public static factory = (bytes: Buffer): FakePipeline => {
    if (FakeSharp.throwOnCall) throw new Error('decode failed');
    return FakeSharp.pipelines[bytes[0] ?? 0] ?? FakeSharp.pipelines[0] as FakePipeline;
  };
}

vi.mock('sharp', () => ({ default: FakeSharp.factory }));

const { SharpImageResizer } = await import('../../../../src/kernel/adapters/media/sharpImageResizer.ts');

const frameOf = (rgba: Uint8Array, timestampMs: number, sourceIndex = 0): GifDecodedFrame => ({
  rgba,
  width: 1,
  height: 1,
  timestampMs,
  delayMs: 100,
  sourceIndex,
});

const requestOf = (overrides: Partial<ImageResizeRequest>): ImageResizeRequest => ({
  bytes: Buffer.from([1, 2, 3]),
  mediaType: 'image/png',
  maxBytes: 100,
  maxDimension: 100,
  ...overrides,
});

test('ffprobe：不可解析 / 非对象 / 无视频流 ⇒ undefined', () => {
  assert.equal(FfprobeJsonParser.parse('not-json'), undefined);
  assert.equal(FfprobeJsonParser.parse('null'), undefined);
  assert.equal(FfprobeJsonParser.parse('"text"'), undefined);
  assert.equal(FfprobeJsonParser.parse('{"streams":[{"codec_type":"audio"}]}'), undefined);
  assert.equal(FfprobeJsonParser.parse('{}'), undefined);
});

test('ffprobe：format 时长 / 分数帧率 / 容器与编码字段', () => {
  const facts = FfprobeJsonParser.parse(
    JSON.stringify({
      format: { duration: '2.500000', format_name: 'mov,mp4' },
      streams: [
        { codec_type: 'audio', codec_name: 'aac' },
        {
          codec_type: 'video',
          codec_name: 'h264',
          width: 1920,
          height: 1080,
          avg_frame_rate: '30000/1001',
        },
      ],
    }),
  );
  assert.equal(facts?.container, 'mov,mp4');
  assert.equal(facts?.codec, 'h264');
  assert.equal(facts?.width, 1920);
  assert.equal(facts?.durationMs, 2500);
  assert.equal(facts?.frameRate, 30000 / 1001);
  assert.equal(facts?.frameCount, 75);
});

test('ffprobe：declared 帧数优先；时长/帧率缺失时 frameCount undefined', () => {
  const declared = FfprobeJsonParser.parse(
    JSON.stringify({
      streams: [
        { codec_type: 'video', nb_frames: '48', avg_frame_rate: '24', width: 10, height: 10 },
      ],
    }),
  );
  assert.equal(declared?.frameCount, 48);
  assert.equal(declared?.durationMs, undefined);

  const readFrames = FfprobeJsonParser.parse(
    JSON.stringify({ streams: [{ codec_type: 'video', nb_read_frames: '7' }] }),
  );
  assert.equal(readFrames?.frameCount, 7);

  const unknown = FfprobeJsonParser.parse(
    JSON.stringify({ streams: [{ codec_type: 'video', avg_frame_rate: '25' }] }),
  );
  assert.equal(unknown?.frameCount, undefined);
  assert.equal(unknown?.frameRate, 25);
  assert.equal(unknown?.durationMs, undefined);
});

test('ffprobe：非法时长 / 非法帧率写法都回落 undefined', () => {
  const negative = FfprobeJsonParser.parse(
    JSON.stringify({ format: { duration: '-1' }, streams: [{ codec_type: 'video' }] }),
  );
  assert.equal(negative?.durationMs, undefined);
  assert.equal(negative?.frameRate, undefined);
  assert.equal(negative?.frameCount, undefined);

  const badFraction = FfprobeJsonParser.parse(
    JSON.stringify({ streams: [{ codec_type: 'video', avg_frame_rate: '25/0', r_frame_rate: '0' }] }),
  );
  assert.equal(badFraction?.frameRate, undefined);

  const fallback = FfprobeJsonParser.parse(
    JSON.stringify({ streams: [{ codec_type: 'video', avg_frame_rate: 'abc', r_frame_rate: '50' }] }),
  );
  assert.equal(fallback?.frameRate, 50);

  const decimal = FfprobeJsonParser.parse(
    JSON.stringify({ streams: [{ codec_type: 'video', avg_frame_rate: '29.97' }] }),
  );
  assert.equal(decimal?.frameRate, 29.97);
});

test('sceneSelector：changedFraction 的边界（尺寸不同 / 空像素 / 阈值上下）', () => {
  assert.equal(FrameSceneSelector.changedFraction(new Uint8Array(3), new Uint8Array(3)), 0);
  assert.equal(
    FrameSceneSelector.changedFraction(new Uint8Array([0, 0, 0, 255]), new Uint8Array([1, 1, 1, 255])),
    0,
  );
  assert.equal(
    FrameSceneSelector.changedFraction(
      new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255]),
      new Uint8Array([255, 0, 0, 255, 0, 0, 0, 255]),
    ),
    0.5,
  );
  assert.equal(
    FrameSceneSelector.changedFraction(
      new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255]),
      new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255]).subarray(0, 6),
    ),
    1,
  );
});

test('sceneSelector：首帧必选 / 低变化跳过 / 最小间隔 / 超上限抽稀', () => {
  const selector = new FrameSceneSelector({ threshold: 0.5, maxFrames: 2, minGapMs: 100 });
  assert.deepEqual(selector.selected, []);
  selector.consider(frameOf(new Uint8Array([0, 0, 0, 255]), 0, 0));
  assert.equal(selector.selected.length, 1);
  selector.consider(frameOf(new Uint8Array([0, 0, 0, 255]), 100, 1));
  assert.equal(selector.selected.length, 1);
  selector.consider(frameOf(new Uint8Array([255, 255, 255, 255]), 200, 2));
  assert.equal(selector.selected.length, 2);
  selector.consider(frameOf(new Uint8Array([0, 0, 0, 255]), 250, 3));
  assert.equal(selector.selected.length, 2);
  selector.consider(frameOf(new Uint8Array([255, 255, 255, 255]), 400, 4));
  assert.equal(selector.selected.length, 2);
  selector.consider(frameOf(new Uint8Array([0, 0, 0, 255]), 600, 5));
  assert.equal(selector.selected.length, 2);
  assert.deepEqual(selector.selected.map((frame) => (frame as unknown as { readonly sourceIndex: number }).sourceIndex), [0, 5]);
});

test('sharpResizer：available 与未超预算原样返回', async () => {
  FakeSharp.pipelines = [new FakePipeline({ width: 100, height: 80, format: 'png' }, [])];
  const resizer = new SharpImageResizer();
  assert.equal(await resizer.available(), true);
  assert.equal(resizer.name, 'sharp-resizer');
  const outcome = await resizer.resize(requestOf({ maxBytes: 1_000, maxDimension: 1_000 }));
  assert.deepEqual(outcome, {
    bytes: Buffer.from([1, 2, 3]),
    mediaType: 'image/png',
    width: 100,
    height: 80,
    resized: false,
  });
});

test('sharpResizer：元数据缺失 / SVG / 解码失败 ⇒ undefined', async () => {
  const resizer = new SharpImageResizer();
  FakeSharp.pipelines = [new FakePipeline({ height: 80, format: 'png' }, [])];
  assert.equal(await resizer.resize(requestOf({ maxBytes: 0 })), undefined);

  FakeSharp.pipelines = [new FakePipeline({ width: 10, height: 10, format: 'svg' }, [])];
  assert.equal(await resizer.resize(requestOf({ maxBytes: 0 })), undefined);

  FakeSharp.throwOnCall = true;
  assert.equal(await resizer.resize(requestOf({ maxBytes: 0 })), undefined);
  FakeSharp.throwOnCall = false;
});

test('sharpResizer：超字节预算按 jpeg 重编码；png 路径与未知格式回落', async () => {
  const resizer = new SharpImageResizer();
  FakeSharp.pipelines = [
    new FakePipeline({ width: 400, height: 300, format: 'jpeg' }, [
      { data: Buffer.from('large'), info: { format: 'jpeg', width: 300, height: 225 } },
      { data: Buffer.from('s'), info: { format: 'jpeg', width: 200, height: 150 } },
    ]),
  ];
  const jpeg = await resizer.resize(requestOf({ maxBytes: 2 }));
  assert.deepEqual(jpeg, {
    bytes: Buffer.from('s'),
    mediaType: 'image/jpeg',
    width: 200,
    height: 150,
    resized: true,
  });

  FakeSharp.pipelines = [
    new FakePipeline({ width: 400, height: 300, format: 'png' }, [
      { data: Buffer.from('p'), info: { format: 'unknown', width: 200, height: 100 } },
    ]),
  ];
  const png = await resizer.resize(
    requestOf({ maxBytes: 2, mediaType: 'image/png', preferFormat: 'png' }),
  );
  assert.equal(png?.mediaType, 'image/png');

  FakeSharp.pipelines = [
    new FakePipeline({ width: 400, height: 300, format: 'png' }, [
      { data: Buffer.from('jpeg'), info: { format: 'jpeg', width: 100, height: 100 } },
    ]),
  ];
  const converted = await resizer.resize(requestOf({ maxBytes: 1_000, preferFormat: 'jpeg' }));
  assert.equal(converted?.resized, true);
});

test('sharpResizer：逐步缩小仍超预算 ⇒ undefined；到下限也 ⇒ undefined', async () => {
  const resizer = new SharpImageResizer();
  const tooBig = { data: Buffer.alloc(64), info: { format: 'jpeg', width: 400, height: 300 } };
  FakeSharp.pipelines = [
    new FakePipeline({ width: 400, height: 300, format: 'jpeg' }, new Array(7).fill(tooBig)),
  ];
  assert.equal(await resizer.resize(requestOf({ maxBytes: 1 })), undefined);

  const atFloor = { data: Buffer.alloc(64), info: { format: 'jpeg', width: 256, height: 200 } };
  FakeSharp.pipelines = [
    new FakePipeline({ width: 400, height: 300, format: 'jpeg' }, [atFloor]),
  ];
  assert.equal(await resizer.resize(requestOf({ maxBytes: 1 })), undefined);
});

test('mediaProcessRunner：正常 close / 输出截断 / stderr 上限 / spawn 错误', async () => {
  class FakeChild implements SpawnedMediaChild {
    public readonly stdout = new EventEmitter();
    public readonly stderr = new EventEmitter();
    public readonly signals: (NodeJS.Signals | undefined)[] = [];
    private readonly emitter = new EventEmitter();

    public on(event: 'error', listener: (error: Error) => void): this;
    public on(event: 'close', listener: (code: number | null) => void): this;
    public on(event: 'error' | 'close', listener: ((error: Error) => void) | ((code: number | null) => void)): this {
      this.emitter.on(event, listener);
      return this;
    }

    public kill(signal?: NodeJS.Signals): void {
      this.signals.push(signal);
    }

    public emitError(error: Error): void {
      this.emitter.emit('error', error);
    }

    public emitClose(code: number | null): void {
      this.emitter.emit('close', code);
    }
  }

  const okChild = new FakeChild();
  const runner = new SpawnMediaProcessRunner(() => okChild);
  const pending = runner.run({
    command: 'ffmpeg',
    args: ['-i', 'x'],
    timeoutMs: 5_000,
    maxOutputBytes: 4,
  });
  okChild.stdout.emit('data', Buffer.from('abcdef'));
  okChild.stdout.emit('data', Buffer.from('zz'));
  okChild.stderr.emit('data', Buffer.alloc(300 * 1024));
  okChild.stderr.emit('data', Buffer.from('more'));
  okChild.emitClose(0);
  const outcome = await pending;
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.stdout.toString(), 'abcd');
  assert.equal(outcome.truncated, true);
  assert.ok(outcome.stderr.length <= 256 * 1024);

  const errorChild = new FakeChild();
  const errorRunner = new SpawnMediaProcessRunner(() => errorChild);
  const errorPending = errorRunner.run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 5_000,
    maxOutputBytes: 10,
  });
  errorChild.emitError(new Error('ENOENT'));
  const errorOutcome = await errorPending;
  assert.equal(errorOutcome.spawnError, 'ENOENT');
});

test('mediaProcessRunner：超时先 SIGTERM，宽限后 SIGKILL 并强制结算', async () => {
  vi.useFakeTimers();
  try {
    class FakeChild implements SpawnedMediaChild {
      public readonly stdout = new EventEmitter();
      public readonly stderr = new EventEmitter();
      public readonly signals: (NodeJS.Signals | undefined)[] = [];
      private readonly emitter = new EventEmitter();

      public on(event: 'error', listener: (error: Error) => void): this;
      public on(event: 'close', listener: (code: number | null) => void): this;
      public on(event: 'error' | 'close', listener: ((error: Error) => void) | ((code: number | null) => void)): this {
        this.emitter.on(event, listener);
        return this;
      }

      public kill(signal?: NodeJS.Signals): void {
        this.signals.push(signal);
      }
    }
    const child = new FakeChild();
    const runner = new SpawnMediaProcessRunner(() => child);
    const pending = runner.run({
      command: 'ffmpeg',
      args: [],
      timeoutMs: 10,
      maxOutputBytes: 10,
    });
    await vi.advanceTimersByTimeAsync(10);
    assert.deepEqual(child.signals, [undefined]);
    await vi.advanceTimersByTimeAsync(3_000);
    assert.deepEqual(child.signals, [undefined, 'SIGKILL']);
    const outcome = await pending;
    assert.equal(outcome.timedOut, true);
    assert.equal(outcome.exitCode, null);
  } finally {
    vi.useRealTimers();
  }
});
