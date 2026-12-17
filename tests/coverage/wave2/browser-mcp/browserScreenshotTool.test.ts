/**
 * `BrowserScreenshotTool` 覆盖率补测（wave2 / browser-mcp）。
 *
 * 全部经注入的假会话 / 假缩放端口驱动，落盘到 `attestkern-cov-f-` 临时目录；不启动真实浏览器。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import type { BrowserLimits } from '../../../../src/contracts/ports/config/runtimeLimits/browserLimits.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { BrowserScreenshotTool } from '../../../../src/kernel/adapters/tool/browser/browserScreenshotTool.ts';
import type {
  ScreenshotSession,
} from '../../../../src/kernel/adapters/tool/browser/browserScreenshotTool/screenshotSession.ts';
import type { ImageResizerPort } from '../../../../src/kernel/adapters/tool/browser/browserScreenshotTool/imageResizerPort.ts';
import type {
  ScreenshotRequest,
  ScreenshotResult,
} from '../../../../src/kernel/adapters/browser/browserSession.ts';
import { BrowserSession } from '../../../../src/kernel/adapters/browser/browserSession.ts';
import { PlaywrightBrowserSession } from '../../../../src/kernel/adapters/browser/playwrightBrowserSession.ts';
import { PngEncoder } from '../../../../src/kernel/media/pngEncoder.ts';

const PNG_1X1 = PngEncoder.encode({
  rgba: new Uint8Array([10, 20, 30, 255]),
  width: 1,
  height: 1,
});

const roots: string[] = [];

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-f-'));
  roots.push(root);
  return root;
};

const limitsOf = (idleCloseMs: number): BrowserLimits => ({
  actionTimeoutMs: 30_000,
  loadTimeoutMs: 30_000,
  commandTimeoutMs: 30_000,
  connectTimeoutMs: 5_000,
  launchTimeoutMs: 5_000,
  probeTimeoutMs: 2_000,
  idleCloseMs,
});

const callOf = (args: Record<string, unknown>): ToolCall => ({
  id: 'call-1',
  name: 'browser_screenshot',
  arguments: args,
});

const contextOf = (root?: string): ToolContext => ({
  sessionId: 'session-1',
  workspaceRoot: root ?? '',
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

class FakeScreenshotSession implements ScreenshotSession {
  public readonly requests: ScreenshotRequest[] = [];
  public closes = 0;
  public png: Buffer = PNG_1X1;
  public error: unknown;
  public finalUrl = 'https://final.example/';
  public width = 1;
  public height = 1;
  public title = 'Example';

  public async screenshot(request: ScreenshotRequest): Promise<ScreenshotResult> {
    this.requests.push(request);
    if (this.error !== undefined) throw this.error;
    return {
      png: this.png,
      width: this.width,
      height: this.height,
      finalUrl: this.finalUrl,
      title: this.title,
    };
  }

  public async close(): Promise<void> {
    this.closes += 1;
  }
}

class ThrowingPlaywrightSession extends PlaywrightBrowserSession {
  public closes = 0;

  public constructor(private readonly failure: unknown) {
    super({ executablePath: '/fake/chrome' });
  }

  public override async screenshot(_request: ScreenshotRequest): Promise<ScreenshotResult> {
    throw this.failure;
  }

  public override async close(): Promise<void> {
    this.closes += 1;
  }
}

class FakeResizer implements ImageResizerPort {
  public readonly requests: Parameters<ImageResizerPort['resize']>[0][] = [];
  public outcome: Awaited<ReturnType<ImageResizerPort['resize']>>;

  public constructor(outcome: Awaited<ReturnType<ImageResizerPort['resize']>>) {
    this.outcome = outcome;
  }

  public async resize(
    request: Parameters<ImageResizerPort['resize']>[0],
  ): Promise<Awaited<ReturnType<ImageResizerPort['resize']>>> {
    this.requests.push(request);
    return this.outcome;
  }
}

const toolOf = (
  root: string,
  session: ScreenshotSession,
  extra: {
    readonly resizer?: ImageResizerPort;
    readonly cdpSessionFactory?: () => ScreenshotSession;
    readonly limits?: BrowserLimits;
  } = {},
): BrowserScreenshotTool =>
  new BrowserScreenshotTool(root, {
    factory: () => session,
    ...(extra.cdpSessionFactory !== undefined
      ? { cdpSessionFactory: extra.cdpSessionFactory }
      : {}),
    ...(extra.resizer !== undefined ? { resizer: extra.resizer } : {}),
    ...(extra.limits !== undefined ? { limits: extra.limits } : {}),
  });

test('handle：url 缺失 / 协议非法直接失败，不建会话', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session);

  const missing = await tool.handle(callOf({}), contextOf(root));
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? '', /缺少 url/u);

  const unsupported = await tool.handle(
    callOf({ url: 'file:///etc/passwd' }),
    contextOf(root),
  );
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error ?? '', /不支持的地址协议/u);

  const empty = await tool.handle(callOf({ url: '   ' }), contextOf(root));
  assert.equal(empty.ok, false);
  assert.equal(session.requests.length, 0);
  await tool.close();
});

test('handle：成功截图落盘到默认路径，附件为原始 PNG', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session);

  const result = await tool.handle(
    callOf({ url: 'data:text/html,<h1>hi</h1>' }),
    contextOf(root),
  );

  assert.equal(result.ok, true);
  assert.equal(result.callId, 'call-1');
  assert.match(result.output ?? '', /已截图 https:\/\/final\.example\//u);
  assert.match(result.output ?? '', /1×1/u);
  assert.deepEqual(session.requests[0], {
    url: 'data:text/html,<h1>hi</h1>',
    width: 1280,
    height: 800,
    fullPage: false,
    waitMs: 500,
  });
  assert.equal(result.files?.length, 1);
  const file = result.files?.[0];
  assert.equal(file?.mediaType, 'image/png');
  assert.match(file?.name ?? '', /^[^/\\]+\.png$/u);
  assert.equal(file?.data, PNG_1X1.toString('base64'));

  const screenshots = join(root, '.attestkern', 'screenshots');
  const names = readdirSync(screenshots);
  assert.equal(names.length, 1);
  assert.deepEqual(readFileSync(join(screenshots, names[0] ?? '')), PNG_1X1);
  await tool.close();
});

test('handle：显式 output_path + context 工作区优先 + 子目录自动创建', async () => {
  const root = tempRoot();
  const runtimeRoot = tempRoot();
  const session = new FakeScreenshotSession();
  session.png = PNG_1X1;
  const tool = toolOf(root, session);

  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'shots/page.png' }),
    contextOf(runtimeRoot),
  );

  assert.equal(result.ok, true);
  assert.match(result.output ?? '', /shots\/page\.png/u);
  assert.deepEqual(readFileSync(join(runtimeRoot, 'shots', 'page.png')), PNG_1X1);
  assert.equal(result.files?.[0]?.name, 'page.png');
  await tool.close();
});

test('handle：context 工作区为空串时回落到装配期根', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session);
  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'fallback.png' }),
    contextOf(''),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(readFileSync(join(root, 'fallback.png')), PNG_1X1);
  await tool.close();
});

test('handle：绝对路径 / 越界路径拒绝', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session);

  const absolute = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: join(root, 'abs.png') }),
    contextOf(root),
  );
  assert.equal(absolute.ok, false);
  assert.match(absolute.error ?? '', /绝对路径/u);

  const escaped = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: '../escape.png' }),
    contextOf(root),
  );
  assert.equal(escaped.ok, false);
  assert.match(escaped.error ?? '', /路径越界/u);
  assert.equal(session.requests.length, 0);
  await tool.close();
});

test('handle：宽高 / 等待参数夹紧到合法区间', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session);

  await tool.handle(
    callOf({
      url: 'data:text/html,a',
      width: 1,
      height: 9_999,
      wait_ms: 999_999,
      full_page: true,
    }),
    contextOf(root),
  );
  assert.deepEqual(session.requests[0]?.width, 64);
  assert.deepEqual(session.requests[0]?.height, 4096);
  assert.equal(session.requests[0]?.waitMs, 20_000);
  assert.equal(session.requests[0]?.fullPage, true);

  await tool.handle(
    callOf({
      url: 'data:text/html,b',
      width: 'abc',
      height: 0,
      wait_ms: -5,
      full_page: 'yes',
    }),
    contextOf(root),
  );
  assert.equal(session.requests[1]?.width, 1280);
  assert.equal(session.requests[1]?.height, 800);
  assert.equal(session.requests[1]?.waitMs, 500);
  assert.equal(session.requests[1]?.fullPage, false);

  await tool.handle(
    callOf({ url: 'data:text/html,c', width: null, height: '', wait_ms: 1 }),
    contextOf(root),
  );
  assert.equal(session.requests[2]?.width, 1280);
  assert.equal(session.requests[2]?.height, 800);
  // 等待时长与视口尺寸下界不同：1ms 就是 1ms（旧实现被 MIN_DIMENSION=64 污染）。
  assert.equal(session.requests[2]?.waitMs, 1);

  await tool.handle(
    callOf({ url: 'data:text/html,d', width: 5_000, height: 20 }),
    contextOf(root),
  );
  assert.equal(session.requests[3]?.width, 4096);
  assert.equal(session.requests[3]?.height, 64);
  await tool.close();
});

test('handle：超过单图字节上限时失败且不落盘', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  session.png = Buffer.alloc(BrowserScreenshotTool.MAX_IMAGE_BYTES + 1);
  const tool = toolOf(root, session);

  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'big.png' }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /超过单张上限/u);
  assert.deepEqual(readdirSync(root), []);
  await tool.close();
});

test('handle：落盘失败（目标是目录）给出可读错误', async () => {
  const root = tempRoot();
  mkdirSync(join(root, 'blocked'));
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session);

  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'blocked' }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /截图写入失败/u);
  await tool.close();
});

test('handle：output_path 为 "." 时相对路径回落为原文并落盘失败', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session);
  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: '.' }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /截图写入失败/u);
  await tool.close();
});

test('handle：Playwright 会话失败回退 CDP（成功 / 再失败）', async () => {
  const root = tempRoot();

  const playwrightFailure = new ThrowingPlaywrightSession(new Error('launch-crashed'));
  const cdpSuccess = new FakeScreenshotSession();
  const recovered = toolOf(root, playwrightFailure, {
    cdpSessionFactory: () => cdpSuccess,
  });
  const ok = await recovered.handle(
    callOf({ url: 'data:text/html,x', output_path: 'fallback-ok.png' }),
    contextOf(root),
  );
  assert.equal(ok.ok, true);
  assert.equal(playwrightFailure.closes, 1);
  assert.equal(cdpSuccess.requests.length, 1);
  await recovered.close();

  const playwrightAgain = new ThrowingPlaywrightSession(new Error('launch-crashed'));
  const cdpFailure = new FakeScreenshotSession();
  cdpFailure.error = new Error('cdp-down');
  const failed = toolOf(root, playwrightAgain, {
    cdpSessionFactory: () => cdpFailure,
  });
  const error = await failed.handle(
    callOf({ url: 'data:text/html,x', output_path: 'fallback-bad.png' }),
    contextOf(root),
  );
  assert.equal(error.ok, false);
  assert.match(error.error ?? '', /网页截图失败/u);
  await failed.close();
});

test('handle：非 Playwright 会话失败不触发回退，错误按类别给建议', async () => {
  const root = tempRoot();

  const cases: { readonly error: unknown; readonly pattern: RegExp }[] = [
    { error: new Error('未找到 Chrome/Edge 可执行文件'), pattern: /未安装浏览器/u },
    { error: Object.assign(new Error('whatever'), { name: 'AbortError' }), pattern: /探测超时/u },
    { error: new Error('CDP WebSocket 连接失败'), pattern: /CDP 端点不可达/u },
    { error: new Error('mystery'), pattern: /网页截图失败: mystery/u },
  ];
  for (const item of cases) {
    const session = new FakeScreenshotSession();
    session.error = item.error;
    const tool = toolOf(root, session, {
      cdpSessionFactory: () => {
        throw new Error('不应回退');
      },
    });
    const result = await tool.handle(
      callOf({ url: 'data:text/html,x', output_path: 'x.png' }),
      contextOf(root),
    );
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', item.pattern);
    await tool.close();
  }
});

test('附件：无缩放端口 / 缩放返回 undefined / 未缩放时均交付原图', async () => {
  const root = tempRoot();
  const noResizer = new FakeScreenshotSession();
  const plain = toolOf(root, noResizer);
  const plainResult = await plain.handle(
    callOf({ url: 'data:text/html,x', output_path: 'plain.png' }),
    contextOf(root),
  );
  assert.equal(plainResult.files?.[0]?.mediaType, 'image/png');
  assert.doesNotMatch(plainResult.output ?? '', /压缩版/u);
  await plain.close();

  const undefinedOutcome = new FakeResizer(undefined);
  const undefinedTool = toolOf(root, new FakeScreenshotSession(), {
    resizer: undefinedOutcome,
  });
  const undefinedResult = await undefinedTool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'u.png' }),
    contextOf(root),
  );
  assert.equal(undefinedResult.files?.[0]?.mediaType, 'image/png');
  assert.equal(undefinedOutcome.requests.length, 1);
  assert.equal(undefinedOutcome.requests[0]?.preferFormat, 'jpeg');
  assert.equal(undefinedOutcome.requests[0]?.maxDimension, 1600);
  assert.equal(undefinedOutcome.requests[0]?.maxBytes, 500 * 1024);
  await undefinedTool.close();

  const notResized = new FakeResizer({
    resized: false,
    mediaType: 'image/png',
    bytes: new Uint8Array([1, 2, 3]),
    width: 1,
    height: 1,
  });
  const notResizedTool = toolOf(root, new FakeScreenshotSession(), { resizer: notResized });
  const notResizedResult = await notResizedTool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'n.png' }),
    contextOf(root),
  );
  assert.equal(notResizedResult.files?.[0]?.mediaType, 'image/png');
  await notResizedTool.close();
});

test('附件：缩放为 JPEG 时改扩展名并附压缩说明；PNG 时保留原名', async () => {
  const root = tempRoot();
  const jpegBytes = new Uint8Array([9, 8, 7, 6]);
  const jpegResizer = new FakeResizer({
    resized: true,
    mediaType: 'image/jpeg',
    bytes: jpegBytes,
    width: 1600,
    height: 900,
  });
  const jpegTool = toolOf(root, new FakeScreenshotSession(), { resizer: jpegResizer });
  const jpegResult = await jpegTool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'shot.png' }),
    contextOf(root),
  );
  assert.equal(jpegResult.files?.[0]?.name, 'shot.jpg');
  assert.equal(jpegResult.files?.[0]?.mediaType, 'image/jpeg');
  assert.equal(jpegResult.files?.[0]?.data, Buffer.from(jpegBytes).toString('base64'));
  assert.match(jpegResult.output ?? '', /压缩版（1600×900，4 字节）/u);
  assert.match(
    jpegResult.output ?? '',
    new RegExp(`原图 ${String(PNG_1X1.byteLength)} 字节仍在 shot\\.png`, 'u'),
  );
  await jpegTool.close();

  const pngResizer = new FakeResizer({
    resized: true,
    mediaType: 'image/png',
    bytes: new Uint8Array([1, 2]),
    width: 10,
    height: 10,
  });
  const pngTool = toolOf(root, new FakeScreenshotSession(), { resizer: pngResizer });
  const pngResult = await pngTool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'keep.png' }),
    contextOf(root),
  );
  assert.equal(pngResult.files?.[0]?.name, 'keep.png');
  assert.equal(pngResult.files?.[0]?.mediaType, 'image/png');
  await pngTool.close();
});

test('空闲自动关闭：定时器到期后关闭会话', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session, { limits: limitsOf(10) });

  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'idle.png' }),
    contextOf(root),
  );
  assert.equal(result.ok, true);
  assert.equal(session.closes, 0);
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 40);
  });
  assert.equal(session.closes, 1);
});

test('空闲计时器：连续调用只保留最后一个计划（关闭仅一次）', async () => {
  const root = tempRoot();
  const session = new FakeScreenshotSession();
  const tool = toolOf(root, session, { limits: limitsOf(20) });

  await tool.handle(callOf({ url: 'data:text/html,a', output_path: 'a.png' }), contextOf(root));
  await tool.handle(callOf({ url: 'data:text/html,b', output_path: 'b.png' }), contextOf(root));
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 50);
  });
  assert.equal(session.closes, 1);
});

test('close：幂等；关闭后下一次 handle 重新建会话', async () => {
  const root = tempRoot();
  const first = new FakeScreenshotSession();
  const second = new FakeScreenshotSession();
  let built = 0;
  const tool = new BrowserScreenshotTool(root, {
    factory: () => {
      built += 1;
      return built === 1 ? first : second;
    },
  });

  await tool.handle(callOf({ url: 'data:text/html,x', output_path: 'one.png' }), contextOf(root));
  await tool.close();
  assert.equal(first.closes, 1);
  await tool.close();
  assert.equal(first.closes, 1);

  await tool.handle(callOf({ url: 'data:text/html,y', output_path: 'two.png' }), contextOf(root));
  assert.equal(second.requests.length, 1);
  await tool.close();
  assert.equal(second.closes, 1);
});

test('availability：静态探测透传注入输入', async () => {
  const report = await BrowserScreenshotTool.availability({
    env: {},
    locate: () => ({ executable: '/opt/chrome', searched: ['/opt/chrome'] }),
  });
  assert.equal(report.available, true);
  assert.equal(report.executable, '/opt/chrome');
});

test('默认工厂：未注入 limits/ssrf 时两个会话都按空选项构造', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', '');
  const playwrightShot = vi
    .spyOn(PlaywrightBrowserSession.prototype, 'screenshot')
    .mockRejectedValue(new Error('playwright-missing'));
  vi.spyOn(PlaywrightBrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const cdpShot = vi
    .spyOn(BrowserSession.prototype, 'screenshot')
    .mockRejectedValue(new Error('cdp-missing'));
  vi.spyOn(BrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const root = tempRoot();
  const tool = new BrowserScreenshotTool(root, { chromiumSandbox: true });

  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'defaults.png' }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.equal(playwrightShot.mock.calls.length, 1);
  assert.equal(cdpShot.mock.calls.length, 1);
  await tool.close();
});

test('defaultSession：env=cdp 时走零依赖 BrowserSession（注入缝缺失处用原型桩证明构造）', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', 'cdp');
  const screenshot = vi
    .spyOn(BrowserSession.prototype, 'screenshot')
    .mockRejectedValue(new Error('未找到 Chrome/Edge 可执行文件'));
  const close = vi.spyOn(BrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const root = tempRoot();
  const tool = new BrowserScreenshotTool(root, { limits: limitsOf(1_000), ssrf: { allowPrivate: true } });

  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'cdp.png' }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /未安装浏览器/u);
  assert.equal(screenshot.mock.calls.length, 1);
  await tool.close();
  assert.equal(close.mock.calls.length, 1);
});

test('defaultSession：env=cdp 且无 limits/ssrf 时按空选项构造 BrowserSession', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', 'cdp');
  const screenshot = vi
    .spyOn(BrowserSession.prototype, 'screenshot')
    .mockRejectedValue(new Error('未找到 Chrome/Edge 可执行文件'));
  vi.spyOn(BrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const root = tempRoot();
  const tool = new BrowserScreenshotTool(root);

  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'cdp-empty.png' }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.equal(screenshot.mock.calls.length, 1);
  await tool.close();
});

test('默认工厂：未指定引擎时走 Playwright，失败再降级 CDP 会话', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', '');
  const playwrightShot = vi
    .spyOn(PlaywrightBrowserSession.prototype, 'screenshot')
    .mockRejectedValue(new Error('playwright-missing'));
  const playwrightClose = vi
    .spyOn(PlaywrightBrowserSession.prototype, 'close')
    .mockResolvedValue(undefined);
  const cdpShot = vi
    .spyOn(BrowserSession.prototype, 'screenshot')
    .mockRejectedValue(new Error('cdp-missing'));
  const cdpClose = vi.spyOn(BrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const root = tempRoot();
  const tool = new BrowserScreenshotTool(root, {
    limits: limitsOf(1_000),
    ssrf: { allowPrivate: true },
  });

  const result = await tool.handle(
    callOf({ url: 'data:text/html,x', output_path: 'pw.png' }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /网页截图失败/u);
  assert.equal(playwrightShot.mock.calls.length, 1);
  assert.equal(playwrightClose.mock.calls.length, 1);
  assert.equal(cdpShot.mock.calls.length, 1);
  await tool.close();
  assert.equal(cdpClose.mock.calls.length, 1);
});
