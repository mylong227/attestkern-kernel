/**
 * Wave2 / media：`ViewImageTool` 的交付与拒绝面。
 *
 * 判据口径：临时目录 + 真实 PNG/JPEG 头 + 注入缩放端口；**不联网、不依赖 sharp**。
 * 覆盖越界、ENOENT、非图片、读前硬上限、单图上限、缩放成功/放弃两条通道与文件名提取。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import type { ImageResizeOutcome } from '../../../../src/contracts/ports/media/imageResizer/imageResizeOutcome.ts';
import type { ImageResizeRequest } from '../../../../src/contracts/ports/media/imageResizer/imageResizeRequest.ts';
import type { ImageResizerPort } from '../../../../src/contracts/ports/media/imageResizer/imageResizerPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { ViewImageTool } from '../../../../src/kernel/adapters/tool/media/viewImageTool.ts';
import { PngEncoder } from '../../../../src/kernel/media/pngEncoder.ts';

const tempDirs: string[] = [];

const tempRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-e-viewimg-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const pngOf = (width: number, height: number): Buffer =>
  PngEncoder.encode({
    rgba: Buffer.alloc(width * height * 4, 0xff),
    width,
    height,
  });

const callOf = (path: string): ToolCall =>
  ({ id: 'call-img', name: 'view_image', arguments: { path } }) as unknown as ToolCall;

const contextOf = (root: string): ToolContext => ({ sessionId: 's-1', workspaceRoot: root });

class ResizerStub implements ImageResizerPort {
  public readonly name = 'stub-resizer';
  public readonly requests: ImageResizeRequest[] = [];
  private readonly outcome: ImageResizeOutcome | undefined;

  public constructor(outcome: ImageResizeOutcome | undefined) {
    this.outcome = outcome;
  }

  public async resize(request: ImageResizeRequest): Promise<ImageResizeOutcome | undefined> {
    this.requests.push(request);
    return this.outcome;
  }
}

test('view_image：缺省 path 参数视为空串（工作区根不可读 ⇒ 读取失败）', async () => {
  const root = tempRoot();
  const tool = new ViewImageTool(root);
  const call = { id: 'call-empty', name: 'view_image', arguments: {} } as unknown as ToolCall;
  const result = await tool.handle(call, contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /是|EISDIR|EACCES|EPERM|illegal|目录/u);
});

test('view_image：越界路径拒绝，错误里回显工作区根', async () => {
  const root = tempRoot();
  const tool = new ViewImageTool(root);
  const result = await tool.handle(callOf('../escape.png'), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /路径越界/u);
  assert.match(result.error ?? '', /请改用相对此根目录的路径/u);
});

test('view_image：文件不存在给出 ENOENT 可行动文案', async () => {
  const root = tempRoot();
  const tool = new ViewImageTool(root);
  const result = await tool.handle(callOf('missing.png'), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /不存在或不可读（请先确认路径，或用 glob 查找图片文件）/u);
});

test('view_image：目录读取失败走原始错误详情（非 ENOENT 分支）', async () => {
  const root = tempRoot();
  const tool = new ViewImageTool(root);
  const result = await tool.handle(callOf('.'), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /EISDIR|EACCES|EPERM|illegal operation/u);
});

test('view_image：非图片字节拒绝并列出支持格式', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'note.png'), 'not an image at all');
  const tool = new ViewImageTool(root);
  const result = await tool.handle(callOf('note.png'), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /不是可识别的图片（仅支持 png\/jpg\/gif\/webp\/bmp\/svg\/ico）/u);
});

test('view_image：合法 PNG 交付附件（输出含尺寸/字节数，附件名取 basename）', async () => {
  const root = tempRoot();
  const bytes = pngOf(2, 1);
  writeFileSync(join(root, 'pic.png'), bytes);
  const tool = new ViewImageTool(root);
  const result = await tool.handle(callOf('pic.png'), contextOf(root));
  assert.equal(result.ok, true);
  assert.match(result.output ?? '', /已读取图片 pic\.png（image\/png，2×1/u);
  assert.equal(result.files?.length, 1);
  assert.equal(result.files?.[0]?.name, 'pic.png');
  assert.equal(result.files?.[0]?.mediaType, 'image/png');
  assert.equal(result.files?.[0]?.data, bytes.toString('base64'));
});

test('view_image：子目录路径的附件名只取最后一段', async () => {
  const root = tempRoot();
  const nested = join(root, 'nested');
  mkdirSync(nested);
  writeFileSync(join(nested, 'pic.png'), pngOf(1, 1));
  const tool = new ViewImageTool(root);
  const delivered = await tool.handle(callOf('nested/pic.png'), contextOf(root));
  assert.equal(delivered.ok, true);
  assert.equal(delivered.files?.[0]?.name, 'pic.png');
});

test('view_image：读前硬上限（64 MiB）在 readFile 之前拒绝', async () => {
  const root = tempRoot();
  const target = join(root, 'huge.png');
  writeFileSync(target, '');
  truncateSync(target, ViewImageTool.MAX_READ_BYTES + 1);
  const tool = new ViewImageTool(root);
  const result = await tool.handle(callOf('huge.png'), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /超过可读取上限/u);
});

test('view_image：超过单图上限且无缩放端口 ⇒ 拒绝并声明无法自动压缩', async () => {
  const root = tempRoot();
  const oversized = Buffer.concat([pngOf(1, 1), Buffer.alloc(5 * 1024 * 1024)]);
  writeFileSync(join(root, 'big.png'), oversized);
  const tool = new ViewImageTool(root);
  const result = await tool.handle(callOf('big.png'), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /超过单张上限 5242880 字节/u);
  assert.match(result.error ?? '', /当前装配无图像缩放能力，无法自动压缩/u);
});

test('view_image：缩放端口返回 undefined 且未超限 ⇒ 按原图交付', async () => {
  const root = tempRoot();
  const bytes = pngOf(1, 1);
  writeFileSync(join(root, 'ok.png'), bytes);
  const resizer = new ResizerStub(undefined);
  const tool = new ViewImageTool(root, resizer);
  const result = await tool.handle(callOf('ok.png'), contextOf(root));
  assert.equal(result.ok, true);
  assert.equal(resizer.requests.length, 1);
  assert.equal(resizer.requests[0]?.maxDimension, 1568);
  assert.equal(resizer.requests[0]?.maxBytes, 5 * 1024 * 1024);
  assert.doesNotMatch(result.output ?? '', /已收敛为/u);
});

test('view_image：缩放端口返回 resized=true ⇒ 交付产物并如实说明原图尺寸/字节', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'big.jpg'), pngOf(40, 20));
  const resizedBytes = Buffer.from('resized-bytes');
  const tool = new ViewImageTool(
    root,
    new ResizerStub({
      bytes: resizedBytes,
      mediaType: 'image/jpeg',
      width: 1000,
      height: 500,
      resized: true,
    }),
  );
  const result = await tool.handle(callOf('big.jpg'), contextOf(root));
  assert.equal(result.ok, true);
  assert.match(
    result.output ?? '',
    /原图（40×20、\d+ 字节）已收敛为 1000×500、\d+ 字节的 image\/jpeg 版本交付/u,
  );
  assert.equal(result.files?.[0]?.mediaType, 'image/jpeg');
  assert.equal(result.files?.[0]?.data, resizedBytes.toString('base64'));
});

test('view_image：缩放端口 resized=false ⇒ 不加收敛说明（原样交付）', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'small.png'), pngOf(1, 1));
  const tool = new ViewImageTool(
    root,
    new ResizerStub({
      bytes: pngOf(1, 1),
      mediaType: 'image/png',
      width: 1,
      height: 1,
      resized: false,
    }),
  );
  const result = await tool.handle(callOf('small.png'), contextOf(root));
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.output ?? '', /已收敛为/u);
});

test('view_image：原图尺寸未知时缩放说明只报字节数', async () => {
  const root = tempRoot();
  // 极简 JPEG 头：识别为 image/jpeg 但扫不到 SOF ⇒ 尺寸未知。
  writeFileSync(join(root, 'dims.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0x00]));
  const tool = new ViewImageTool(
    root,
    new ResizerStub({
      bytes: Buffer.from('j'),
      mediaType: 'image/jpeg',
      width: 10,
      height: 10,
      resized: true,
    }),
  );
  const result = await tool.handle(callOf('dims.jpg'), contextOf(root));
  assert.equal(result.ok, true);
  assert.match(result.output ?? '', /原图（4 字节）已收敛为 10×10/u);
  assert.doesNotMatch(result.output ?? '', /undefined/u);
});

test('view_image：原图尺寸未知且无缩放 ⇒ 输出「尺寸未知」', async () => {
  const root = tempRoot();
  writeFileSync(join(root, 'dims.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0x00]));
  const tool = new ViewImageTool(root);
  const result = await tool.handle(callOf('dims.jpg'), contextOf(root));
  assert.equal(result.ok, true);
  assert.match(result.output ?? '', /image\/jpeg，尺寸未知/u);
});


