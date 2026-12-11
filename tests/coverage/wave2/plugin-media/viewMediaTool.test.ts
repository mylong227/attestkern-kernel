/**
 * Wave2 / media：`ViewMediaTool` 的抽帧交付面。
 *
 * 判据口径：临时目录里放最小 GIF/PNG/MP4 头 + 注入假提取器；**不 spawn ffmpeg、不解码真实视频**。
 * 覆盖越界、缺失/不可读、嗅探路由、采样参数收敛、帧→附件（含时序文件名）、失败文案两条来源。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import type { FrameExtractionRequest } from '../../../../src/contracts/ports/media/frameExtractor/frameExtractionRequest.ts';
import type { FrameExtractionResult } from '../../../../src/contracts/ports/media/frameExtractor/frameExtractionResult.ts';
import type { MediaFrameExtractor } from '../../../../src/contracts/ports/media/frameExtractor/mediaFrameExtractor.ts';
import type { MediaFrame } from '../../../../src/contracts/ports/media/mediaTypes/mediaFrame.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { ViewMediaTool } from '../../../../src/kernel/adapters/tool/media/viewMediaTool.ts';
import { MediaConfigResolver } from '../../../../src/kernel/config/mediaConfigResolver.ts';
import { PngEncoder } from '../../../../src/kernel/media/pngEncoder.ts';

const tempDirs: string[] = [];

const tempRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-e-viewmedia-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 最小动画 GIF 头（4×2）：嗅探器只需文件头即可判 kind/container/尺寸。 */
const GIF_HEAD = Buffer.from([
  ...Buffer.from('GIF89a', 'ascii'),
  0x04, 0x00, 0x02, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
  0x3b,
]);

/** 最小 PNG（2×1）：嗅探为静态图片（kind=image）。 */
const PNG = PngEncoder.encode({ rgba: Buffer.alloc(2 * 4, 0xff), width: 2, height: 1 });

/** 最小 MP4 头：第 4–8 字节 `ftyp`。 */
const MP4_HEAD = Buffer.from([
  0x00, 0x00, 0x00, 0x18, ...Buffer.from('ftypisom', 'ascii'), 0x00, 0x00, 0x02, 0x00,
]);

const frameOf = (overrides: Partial<MediaFrame> = {}): MediaFrame => ({
  index: 0,
  timestampMs: 0,
  width: 2,
  height: 1,
  durationMs: undefined,
  mediaType: 'image/png',
  bytes: Buffer.from('frame-0'),
  ...overrides,
});

const callOf = (args: Record<string, unknown>): ToolCall =>
  ({ id: 'call-media', name: 'view_media', arguments: args }) as unknown as ToolCall;

const contextOf = (root: string): ToolContext => ({ sessionId: 's-1', workspaceRoot: root });

class ExtractorStub implements MediaFrameExtractor {
  public readonly name = 'extractor-stub';
  public readonly requests: FrameExtractionRequest[] = [];
  private readonly result: FrameExtractionResult;

  public constructor(result: FrameExtractionResult) {
    this.result = result;
  }

  public supports(kind: string): boolean {
    return kind === 'gif' || kind === 'video';
  }

  public async extract(request: FrameExtractionRequest): Promise<FrameExtractionResult> {
    this.requests.push(request);
    return this.result;
  }
}

const toolOf = (root: string, extractor: MediaFrameExtractor): ViewMediaTool =>
  new ViewMediaTool({
    workspaceRoot: root,
    extractor,
    options: MediaConfigResolver.resolve(undefined, {}),
  });

test('view_media：越界路径拒绝', async () => {
  const root = tempRoot();
  const tool = toolOf(root, new ExtractorStub({ frames: [], probe: {} as never, notes: [], truncated: false }));
  const result = await tool.handle(callOf({ path: '../escape.gif' }), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /路径越界/u);
});

test('view_media：文件不存在拒绝', async () => {
  const root = tempRoot();
  const tool = toolOf(root, new ExtractorStub({ frames: [], probe: {} as never, notes: [], truncated: false }));
  const result = await tool.handle(callOf({ path: 'missing.gif' }), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /不存在或不可读（请先用 glob\/list_dir 确认路径）/u);
});

test('view_media：目录无法作为文件读取 ⇒ 读取失败', async () => {
  const root = tempRoot();
  mkdirSync(join(root, 'folder.gif'));
  const tool = toolOf(root, new ExtractorStub({ frames: [], probe: {} as never, notes: [], truncated: false }));
  const result = await tool.handle(callOf({ path: 'folder.gif' }), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /读取失败（前 64KB 未能读出）/u);
});

test('view_media：缺省 path 视为空串 ⇒ 工作区根目录读取失败', async () => {
  const root = tempRoot();
  const tool = toolOf(root, new ExtractorStub({ frames: [], probe: {} as never, notes: [], truncated: false }));
  const result = await tool.handle(callOf({}), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /读取失败（前 64KB 未能读出）/u);
});

test('view_media：context.signal 原样透传给提取器（取消链不断）', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'a.gif'), GIF_HEAD);
  const extractor = new ExtractorStub({
    frames: [frameOf()],
    probe: {
      kind: 'gif',
      container: 'gif',
      codec: undefined,
      width: 4,
      height: 2,
      durationMs: undefined,
      frameCount: undefined,
      frameRate: undefined,
      animated: true,
    },
    notes: [],
    truncated: false,
  });
  const tool = toolOf(root, extractor);
  const controller = new AbortController();
  await tool.handle(callOf({ path: 'a.gif' }), { ...contextOf(root), signal: controller.signal });
  assert.equal(extractor.requests[0]?.signal, controller.signal);
  controller.abort();
});

test('view_media：成功交付多帧附件（文件名含序号与时间点，png/jpg 各自扩展名）', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'anim.gif'), GIF_HEAD);
  const extractor = new ExtractorStub({
    frames: [
      frameOf({ index: 0, timestampMs: 0, mediaType: 'image/png', bytes: Buffer.from('a') }),
      frameOf({
        index: 1,
        timestampMs: 1234,
        mediaType: 'image/jpeg',
        bytes: Buffer.from('bb'),
        durationMs: 80,
      }),
    ],
    probe: {
      kind: 'gif',
      container: 'gif',
      codec: 'gif',
      width: 4,
      height: 2,
      durationMs: 5_000,
      frameCount: 2,
      frameRate: 12.345,
      animated: true,
    },
    notes: ['已按单帧字节预算缩放 #1'],
    truncated: false,
  });
  const tool = toolOf(root, extractor);
  const result = await tool.handle(
    callOf({ path: 'anim.gif' }),
    contextOf(root),
  );
  assert.equal(result.ok, true);
  assert.equal(result.files?.length, 2);
  assert.equal(result.files?.[0]?.name, 'anim.gif#00_t=0.000s.png');
  assert.equal(result.files?.[1]?.name, 'anim.gif#01_t=1.234s.jpg');
  assert.equal(result.files?.[1]?.mediaType, 'image/jpeg');
  assert.match(result.output ?? '', /已抽帧读取 anim\.gif（gif\/gif，gif，4×2，\d+ 字节）/u);
  assert.match(result.output ?? '', /时长 5\.000s，帧数 2，帧率 12\.35/u);
  assert.match(result.output ?? '', /共交付 2 帧（合计 3 字节）/u);
  assert.match(result.output ?? '', /  #1 t=1\.234s 2×1 2B 时长 80ms/u);
  assert.match(result.output ?? '', /过程说明：\n  - 已按单帧字节预算缩放 #1/u);
});

test('view_media：采样参数收敛（scene / 字符串数字 / 负起点 / 上限夹取 / end）', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'clip.mp4'), MP4_HEAD);
  const extractor = new ExtractorStub({
    frames: [frameOf({ width: 1, height: 1, bytes: Buffer.from('x') })],
    probe: {
      kind: 'video',
      container: 'mp4',
      codec: undefined,
      width: undefined,
      height: undefined,
      durationMs: undefined,
      frameCount: undefined,
      frameRate: undefined,
      animated: true,
    },
    notes: [],
    truncated: false,
  });
  const tool = toolOf(root, extractor);
  const result = await tool.handle(
    callOf({
      path: 'clip.mp4',
      strategy: 'scene',
      max_frames: '3',
      start_ms: '-50',
      end_ms: 2_000,
    }),
    contextOf(root),
  );
  assert.equal(result.ok, true);
  const selection = extractor.requests[0]?.selection;
  assert.equal(selection?.strategy, 'scene');
  assert.equal(selection?.maxFrames, 3);
  assert.equal(selection?.startMs, 0);
  assert.equal(selection?.endMs, 2_000);
  assert.equal(selection?.maxDimension, 1024);
  assert.equal(extractor.requests[0]?.timeoutMs, 120_000);
  assert.match(result.output ?? '', /场景变化（阈值 0\.3）/u);
  assert.match(result.output ?? '', /尺寸未知/u);
  assert.match(result.output ?? '', /帧数 未知，帧率 未知/u);
  assert.doesNotMatch(result.output ?? '', /过程说明/u);
});

test('view_media：max_frames 下界/上界/缺省均收敛到配置', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'a.gif'), GIF_HEAD);
  const extractor = new ExtractorStub({
    frames: [frameOf()],
    probe: {
      kind: 'gif',
      container: 'gif',
      codec: undefined,
      width: 4,
      height: 2,
      durationMs: undefined,
      frameCount: undefined,
      frameRate: undefined,
      animated: true,
    },
    notes: [],
    truncated: false,
  });
  const tool = toolOf(root, extractor);
  await tool.handle(callOf({ path: 'a.gif', max_frames: 0 }), contextOf(root));
  await tool.handle(callOf({ path: 'a.gif', max_frames: 999 }), contextOf(root));
  await tool.handle(callOf({ path: 'a.gif', max_frames: 'abc' }), contextOf(root));
  assert.equal(extractor.requests[0]?.selection.maxFrames, 1);
  assert.equal(extractor.requests[1]?.selection.maxFrames, 8);
  assert.equal(extractor.requests[2]?.selection.maxFrames, 8);
  assert.equal(extractor.requests[2]?.selection.strategy, 'uniform');
});

test('view_media：无帧 + 提取器 notes 非空 ⇒ 原因取自 notes（不重复前置路由文案）', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'a.gif'), GIF_HEAD);
  const tool = toolOf(
    root,
    new ExtractorStub({
      frames: [],
      probe: {
        kind: 'gif',
        container: 'gif',
        codec: 'gif',
        width: 4,
        height: 2,
        durationMs: 100,
        frameCount: 1,
        frameRate: 10,
        animated: true,
      },
      notes: ['本机未找到 ffmpeg：请安装或配置 ATTESTKERN_FFMPEG_PATH'],
      truncated: false,
    }),
  );
  const result = await tool.handle(callOf({ path: 'a.gif' }), contextOf(root));
  assert.equal(result.ok, false);
  assert.equal(
    result.error,
    'a.gif 未能抽出任何帧：本机未找到 ffmpeg：请安装或配置 ATTESTKERN_FFMPEG_PATH',
  );
});

test('view_media：无帧 + notes 为空 + 静态图片 ⇒ 路由转介到 view_image', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'still.png'), PNG);
  const tool = toolOf(
    root,
    new ExtractorStub({
      frames: [],
      probe: {
        kind: 'image',
        container: 'png',
        codec: undefined,
        width: 2,
        height: 1,
        durationMs: undefined,
        frameCount: undefined,
        frameRate: undefined,
        animated: false,
      },
      notes: [],
      truncated: false,
    }),
  );
  const result = await tool.handle(callOf({ path: 'still.png' }), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /这是静态图片（png），不是动画\/视频：请改用 view_image/u);
});

test('view_media：无帧 + notes 为空 + 视频 ⇒ 通用「无法识别/如何转码」文案', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'clip.mp4'), MP4_HEAD);
  const tool = toolOf(
    root,
    new ExtractorStub({
      frames: [],
      probe: {
        kind: 'video',
        container: 'mp4',
        codec: undefined,
        width: undefined,
        height: undefined,
        durationMs: undefined,
        frameCount: undefined,
        frameRate: undefined,
        animated: true,
      },
      notes: [],
      truncated: false,
    }),
  );
  const result = await tool.handle(callOf({ path: 'clip.mp4' }), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /无法识别的媒体格式（mp4）/u);
  assert.match(result.error ?? '', /先用 ffmpeg 转成 mp4/u);
});

test('view_media：工作区根随 ToolContext 切换（子智能体隔离树优先）', async () => {
  const configured = tempRoot();
  const isolated = tempRoot();
  writeFileSync(join(isolated, 'a.gif'), GIF_HEAD);
  const extractor = new ExtractorStub({
    frames: [frameOf()],
    probe: {
      kind: 'gif',
      container: 'gif',
      codec: undefined,
      width: 4,
      height: 2,
      durationMs: undefined,
      frameCount: undefined,
      frameRate: undefined,
      animated: true,
    },
    notes: [],
    truncated: false,
  });
  const tool = toolOf(configured, extractor);
  const result = await tool.handle(callOf({ path: 'a.gif' }), contextOf(isolated));
  assert.equal(result.ok, true);
  assert.equal(extractor.requests[0]?.absolutePath, join(isolated, 'a.gif'));
});

test('工具定义：view_media 参数暴露策略枚举与必填 path', () => {
  const tool = toolOf(tempRoot(), new ExtractorStub({ frames: [], probe: {} as never, notes: [], truncated: false }));
  assert.equal(tool.definition.name, 'view_media');
  assert.deepEqual(tool.definition.parameters.required, ['path']);
  const properties = tool.definition.parameters.properties as Record<
    string,
    { readonly enum?: readonly string[] }
  >;
  assert.deepEqual(properties['strategy']?.enum, ['uniform', 'scene']);
});

