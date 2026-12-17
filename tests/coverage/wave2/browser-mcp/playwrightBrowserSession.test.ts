/**
 * `PlaywrightBrowserSession` 覆盖率补测（wave2 / browser-mcp）。
 *
 * 约束：不启动真实 Chrome/Playwright。`playwright-core` 的 `chromium.launch` 在测试内被替换为
 * 假浏览器工厂（本文件是唯一替换点），页面/上下文/定位器全部为进程内桩。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, test, vi } from 'vitest';

import { PlaywrightBrowserSession } from '../../../../src/kernel/adapters/browser/playwrightBrowserSession.ts';
import { BrowserObservationLimits } from '../../../../src/kernel/adapters/browser/browserObservationLimits.ts';
import { ChromeLocator } from '../../../../src/kernel/adapters/browser/chromeLocator.ts';
import { PngEncoder } from '../../../../src/kernel/media/pngEncoder.ts';

/* -------------------------------------------------------------------------- */
/*                                 假 Playwright                               */
/* -------------------------------------------------------------------------- */

interface GotoResponseLike {
  readonly status: () => number;
}

class FakeLocator {
  public readonly clicks: { readonly timeout: number | undefined }[] = [];
  public readonly fills: { readonly text: string; readonly timeout: number | undefined }[] = [];
  public readonly waits: { readonly state: string; readonly timeout: number }[] = [];
  public ariaSnapshots = 0;
  public ariaSnapshotText = 'button "Save"';
  public throwOnClick: unknown;
  public throwOnFill: unknown;
  public throwOnWait: unknown;

  public first(): FakeLocator {
    return this;
  }

  public async click(options: { readonly timeout?: number | undefined }): Promise<void> {
    if (this.throwOnClick !== undefined) throw this.throwOnClick;
    this.clicks.push({ ...options, timeout: options.timeout });
  }

  public async fill(
    text: string,
    options: { readonly timeout?: number | undefined },
  ): Promise<void> {
    if (this.throwOnFill !== undefined) throw this.throwOnFill;
    this.fills.push({ text, ...options, timeout: options.timeout });
  }

  public async waitFor(options: { readonly state: string; readonly timeout: number }): Promise<void> {
    if (this.throwOnWait !== undefined) throw this.throwOnWait;
    this.waits.push(options);
  }

  public async ariaSnapshot(): Promise<string> {
    this.ariaSnapshots += 1;
    return this.ariaSnapshotText;
  }
}

class FakeRoute {
  public readonly aborts: string[] = [];
  public continues = 0;

  public constructor(private readonly targetUrl: string) {}

  public request(): { url: () => string } {
    return { url: () => this.targetUrl };
  }

  public async abort(code: string): Promise<void> {
    this.aborts.push(code);
  }

  public async continue(): Promise<void> {
    this.continues += 1;
  }
}

class FakePage {
  public readonly events = new Map<string, ((payload: unknown) => void)[]>();
  public readonly viewports: { readonly width: number; readonly height: number }[] = [];
  public readonly navigations: {
    readonly url: string;
    readonly options: { readonly waitUntil: string; readonly timeout: number; readonly signal?: AbortSignal };
  }[] = [];
  public readonly waits: number[] = [];
  public readonly screenshots: { readonly fullPage: boolean | undefined }[] = [];
  public readonly keyPresses: string[] = [];
  public readonly wheels: { readonly dx: number; readonly dy: number }[] = [];
  public readonly locators: { readonly selector: string; readonly locator: FakeLocator }[] = [];
  public readonly texts: { readonly text: string; readonly locator: FakeLocator }[] = [];
  public readonly keyboard = {
    press: async (key: string): Promise<void> => {
      this.keyPresses.push(key);
    },
  };
  public readonly mouse = {
    wheel: async (dx: number, dy: number): Promise<void> => {
      this.wheels.push({ dx, dy });
    },
  };
  public currentUrl = 'https://final.example/';
  public currentTitle = 'Example';
  public png: Buffer = Buffer.from('not-a-png');
  public gotoResponse: GotoResponseLike | null = null;
  public gotoError: unknown;
  public routePattern: string | undefined;
  public routeHandler: ((route: FakeRoute) => Promise<void>) | undefined;
  public readonly locatorErrors: {
    click?: unknown;
    fill?: unknown;
    wait?: unknown;
  } = {};

  public on(type: string, listener: (payload: unknown) => void): void {
    const list = this.events.get(type) ?? [];
    list.push(listener);
    this.events.set(type, list);
  }

  public emit(type: string, payload: unknown): void {
    for (const listener of this.events.get(type) ?? []) listener(payload);
  }

  public setViewportSize(size: { readonly width: number; readonly height: number }): void {
    this.viewports.push({ width: size.width, height: size.height });
  }

  public async route(
    pattern: string,
    handler: (route: FakeRoute) => Promise<void>,
  ): Promise<void> {
    this.routePattern = pattern;
    this.routeHandler = handler;
  }

  public async goto(
    url: string,
    options: { readonly waitUntil: string; readonly timeout: number },
  ): Promise<GotoResponseLike | null> {
    if (this.gotoError !== undefined) throw this.gotoError;
    this.navigations.push({ url, options });
    return this.gotoResponse;
  }

  public async waitForTimeout(ms: number): Promise<void> {
    this.waits.push(ms);
  }

  public async screenshot(options: { readonly fullPage?: boolean | undefined }): Promise<Buffer> {
    this.screenshots.push({ fullPage: options.fullPage });
    return this.png;
  }

  public url(): string {
    return this.currentUrl;
  }

  public async title(): Promise<string> {
    return this.currentTitle;
  }

  public locator(selector: string): FakeLocator {
    const locator = new FakeLocator();
    locator.throwOnClick = this.locatorErrors.click;
    locator.throwOnFill = this.locatorErrors.fill;
    locator.throwOnWait = this.locatorErrors.wait;
    this.locators.push({ selector, locator });
    return locator;
  }

  public getByText(text: string): FakeLocator {
    const locator = new FakeLocator();
    locator.throwOnWait = this.locatorErrors.wait;
    this.texts.push({ text, locator });
    return locator;
  }
}

class FakeContext {
  public readonly viewports: { readonly width: number; readonly height: number }[] = [];
  public closes = 0;
  public newPageError: unknown;

  public constructor(private readonly pages: FakePage[]) {}

  public async newPage(): Promise<FakePage> {
    if (this.newPageError !== undefined) throw this.newPageError;
    return this.pages[0] ?? new FakePage();
  }

  public async close(): Promise<void> {
    this.closes += 1;
  }
}

class FakeBrowser {
  public readonly launchOptions: {
    readonly executablePath: string;
    readonly headless: boolean;
    readonly args: string[];
  }[] = [];
  public readonly contexts: FakeContext[] = [];
  public readonly contextViewports: { readonly width: number; readonly height: number }[] = [];
  public closes = 0;
  public newContextError: unknown;

  public constructor(private readonly page: FakePage) {}

  public async launch(options: {
    readonly executablePath: string;
    readonly headless: boolean;
    readonly args: string[];
  }): Promise<FakeBrowser> {
    this.launchOptions.push(options);
    return this;
  }

  public async newContext(options: {
    readonly viewport: { readonly width: number; readonly height: number };
  }): Promise<FakeContext> {
    if (this.newContextError !== undefined) throw this.newContextError;
    this.contextViewports.push(options.viewport);
    const context = new FakeContext([this.page]);
    this.contexts.push(context);
    return context;
  }

  public async close(): Promise<void> {
    this.closes += 1;
  }
}

const nodeRequire = createRequire(import.meta.url);
const playwrightModule = nodeRequire('playwright-core') as unknown as {
  chromium: { launch: (options: unknown) => Promise<unknown> };
};
const originals = {
  launch: playwrightModule.chromium.launch,
};

class PlaywrightStub {
  public readonly page = new FakePage();
  public readonly browser = new FakeBrowser(this.page);
  public launchError: unknown;

  public install(): PlaywrightStub {
    playwrightModule.chromium.launch = async (options: unknown): Promise<unknown> => {
      if (this.launchError !== undefined) throw this.launchError;
      return this.browser.launch(
        options as {
          readonly executablePath: string;
          readonly headless: boolean;
          readonly args: string[];
        },
      );
    };
    return this;
  }
}

afterEach(() => {
  playwrightModule.chromium.launch = originals.launch;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const PNG_2X3 = PngEncoder.encode({
  rgba: new Uint8Array(2 * 3 * 4),
  width: 2,
  height: 3,
});

const sessionOf = (
  options: {
    readonly executablePath?: string | undefined;
    readonly headless?: boolean | undefined;
    readonly actionTimeoutMs?: number | undefined;
    readonly loadTimeoutMs?: number | undefined;
    readonly ssrf?: { readonly allowPrivate?: boolean; readonly allowMetadata?: boolean };
    readonly chromiumSandbox?: boolean | undefined;
  } = {},
): PlaywrightBrowserSession =>
  new PlaywrightBrowserSession({
    executablePath: options.executablePath ?? '/fake/chrome',
    ...(options.headless !== undefined ? { headless: options.headless } : {}),
    ...(options.actionTimeoutMs !== undefined ? { actionTimeoutMs: options.actionTimeoutMs } : {}),
    ...(options.loadTimeoutMs !== undefined ? { loadTimeoutMs: options.loadTimeoutMs } : {}),
    ...(options.ssrf !== undefined ? { ssrf: options.ssrf } : {}),
    ...(options.chromiumSandbox !== undefined ? { chromiumSandbox: options.chromiumSandbox } : {}),
  });

/* -------------------------------------------------------------------------- */
/*                                    测试                                     */
/* -------------------------------------------------------------------------- */

test('screenshot：视口 / 导航 / 等待 / 抓图 / PNG 探测与元数据', async () => {
  const stub = new PlaywrightStub().install();
  stub.page.png = PNG_2X3;
  const session = sessionOf({ loadTimeoutMs: 1_234 });

  const result = await session.screenshot({
    url: 'data:text/html,<h1>hi</h1>',
    width: 640,
    height: 480,
    fullPage: true,
    waitMs: 15,
  });

  assert.equal(result.width, 2);
  assert.equal(result.height, 3);
  assert.match(result.finalUrl, /final\.example/u);
  assert.equal(result.title, 'Example');
  assert.deepEqual(stub.page.viewports[0], { width: 640, height: 480 });
  assert.deepEqual(stub.page.waits, [15]);
  assert.deepEqual(stub.page.screenshots, [{ fullPage: true }]);
  assert.equal(stub.page.navigations[0]?.options.timeout, 1_234);
  assert.equal(stub.page.navigations[0]?.options.waitUntil, 'load');
  // 2026-12-12 CR5（R5/p23-3）：沙箱缺省开启，仅显式 chromiumSandbox:false 才降级。
  assert.deepEqual(stub.browser.launchOptions[0]?.args, ['--disable-dev-shm-usage']);
  assert.ok(!stub.browser.launchOptions[0]?.args.includes('--no-sandbox'));

  await session.close();
  assert.equal(stub.browser.closes, 1);
  assert.equal(stub.browser.contexts[0]?.closes, 1);
});

test('screenshot：非图片字节回落到请求尺寸；waitMs=0 不等待；非 headless 透传', async () => {
  const stub = new PlaywrightStub().install();
  stub.page.png = Buffer.from('definitely-not-an-image');
  const session = sessionOf({ headless: false });

  const result = await session.screenshot({
    url: 'data:text/html,x',
    width: 300,
    height: 200,
    fullPage: false,
    waitMs: 0,
  });
  assert.equal(result.width, 300);
  assert.equal(result.height, 200);
  assert.deepEqual(stub.page.waits, []);
  assert.equal(stub.browser.launchOptions[0]?.headless, false);
  assert.equal(stub.page.screenshots[0]?.fullPage, false);

  await session.close();
});

test('screenshot：导航守卫拒绝（元数据地址）时不启动浏览器', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf();
  await assert.rejects(
    session.screenshot({
      url: 'http://169.254.169.254/latest/meta-data',
      width: 100,
      height: 100,
      fullPage: false,
      waitMs: 0,
    }),
    /egress 拦截/u,
  );
  assert.equal(stub.browser.launchOptions.length, 0);
  await session.close();
});

test('screenshot：注入 ssrf 放行私有地址后正常截图', async () => {
  const stub = new PlaywrightStub().install();
  stub.page.png = PNG_2X3;
  const session = sessionOf({ ssrf: { allowPrivate: true, allowMetadata: true } });
  const result = await session.screenshot({
    url: 'http://127.0.0.1:8080/',
    width: 10,
    height: 10,
    fullPage: false,
    waitMs: 0,
  });
  assert.equal(result.width, 2);
  await session.close();
});

test('页面内请求守卫：route 注册后拦截元数据地址 / 放行 data', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf();
  await session.act({ kind: 'console' });
  assert.equal(stub.page.routePattern, '**/*');

  const blocked = new FakeRoute('http://169.254.169.254/latest/meta-data');
  await stub.page.routeHandler?.(blocked);
  assert.deepEqual(blocked.aborts, ['blockedbyclient']);

  const allowed = new FakeRoute('data:text/html,x');
  await stub.page.routeHandler?.(allowed);
  assert.equal(allowed.continues, 1);
  const closed = new FakeRoute('data:text/html,closed');
  const forward = vi.spyOn(closed, 'continue').mockRejectedValueOnce(new Error('page closed'));
  await stub.page.routeHandler?.(closed);
  assert.equal(forward.mock.calls.length, 1);

  await session.close();
});

test('act：goto 有响应 / 无响应 / 守卫拒绝 / 超时参数', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf({ actionTimeoutMs: 777 });

  const denied = await session.act({ kind: 'goto', url: 'http://169.254.169.254/' });
  assert.equal(denied.ok, false);
  assert.match(denied.output, /egress 拦截/u);

  stub.page.gotoResponse = null;
  const noResponse = await session.act({ kind: 'goto', url: 'data:text/html,a' });
  assert.equal(noResponse.ok, true);
  assert.match(noResponse.output, /no-response/u);
  assert.equal(stub.page.navigations.at(-1)?.options.timeout, 777);

  stub.page.gotoResponse = { status: () => 204 };
  const withResponse = await session.act({
    kind: 'goto',
    url: 'data:text/html,b',
    timeoutMs: 321,
  });
  assert.match(withResponse.output, /HTTP 204/u);
  assert.equal(stub.page.navigations.at(-1)?.options.timeout, 321);

  stub.page.gotoError = new Error('net::ERR_FAILED');
  const exploded = await session.act({ kind: 'goto', url: 'data:text/html,c' });
  assert.equal(exploded.ok, false);
  assert.match(exploded.output, /ERR_FAILED/u);

  await session.close();
});

test('act：click / type / press / scroll 的参数校验与缺省值', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf({ actionTimeoutMs: 999 });

  const noSelector = await session.act({ kind: 'click' });
  assert.equal(noSelector.ok, false);
  assert.match(noSelector.output, /click 需要 selector/u);
  const emptySelector = await session.act({ kind: 'click', selector: '' });
  assert.equal(emptySelector.ok, false);

  const clicked = await session.act({ kind: 'click', selector: '#go', timeoutMs: 12 });
  assert.equal(clicked.ok, true);
  assert.match(clicked.output, /clicked #go/u);
  assert.deepEqual(stub.page.locators[0]?.locator.clicks, [{ timeout: 12 }]);

  const defaultTimeout = await session.act({ kind: 'click', selector: '#go2' });
  assert.equal(defaultTimeout.ok, true);
  assert.deepEqual(stub.page.locators[1]?.locator.clicks, [{ timeout: 999 }]);

  const noTypeSelector = await session.act({ kind: 'type' });
  assert.equal(noTypeSelector.ok, false);
  assert.match(noTypeSelector.output, /type 需要 selector/u);
  const emptyTypeSelector = await session.act({ kind: 'type', selector: '' });
  assert.equal(emptyTypeSelector.ok, false);

  const typed = await session.act({ kind: 'type', selector: '#q', text: 'hello' });
  assert.equal(typed.ok, true);
  assert.match(typed.output, /typed 5 chars/u);
  assert.deepEqual(stub.page.locators[2]?.locator.fills, [{ text: 'hello', timeout: 999 }]);

  const typedEmpty = await session.act({ kind: 'type', selector: '#q2' });
  assert.match(typedEmpty.output, /typed 0 chars/u);

  const pressDefault = await session.act({ kind: 'press' });
  assert.match(pressDefault.output, /pressed Enter/u);
  const pressCustom = await session.act({ kind: 'press', key: 'Tab' });
  assert.match(pressCustom.output, /pressed Tab/u);
  assert.deepEqual(stub.page.keyPresses, ['Enter', 'Tab']);

  const scrollDefault = await session.act({ kind: 'scroll' });
  assert.match(scrollDefault.output, /dx=0 dy=600/u);
  const scrollCustom = await session.act({ kind: 'scroll', dx: 5, dy: 7 });
  assert.match(scrollCustom.output, /dx=5 dy=7/u);
  assert.deepEqual(stub.page.wheels, [
    { dx: 0, dy: 600 },
    { dx: 5, dy: 7 },
  ]);

  stub.page.locatorErrors.click = new Error('detached');
  const clickError = await session.act({ kind: 'click', selector: '#boom' });
  assert.equal(clickError.ok, false);
  assert.match(clickError.output, /detached/u);
  stub.page.locatorErrors.click = undefined;

  await session.close();
});

test('act 将同一个取消信号传递给导航、交互和两种等待操作', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf({ actionTimeoutMs: 250 });
  const { signal } = new AbortController();
  for (const action of [
    { kind: 'goto', url: 'data:text/html,a' },
    { kind: 'click', selector: '#go' },
    { kind: 'type', selector: '#input', text: 'x' },
    { kind: 'wait_for', selector: '#done' },
    { kind: 'wait_for', text: 'ready' },
  ] as const) {
    assert.equal((await session.act({ ...action, signal })).ok, true);
  }
  assert.equal(stub.page.navigations.at(-1)?.options.signal, signal);
  assert.deepEqual(stub.page.locators[0]?.locator.clicks, [{ signal, timeout: 250 }]);
  assert.deepEqual(stub.page.locators[1]?.locator.fills, [{ text: 'x', signal, timeout: 250 }]);
  const wait = [{ state: 'visible', timeout: 5_000, signal }];
  assert.deepEqual(stub.page.locators[2]?.locator.waits, wait);
  assert.deepEqual(stub.page.texts[0]?.locator.waits, wait);
  await session.close();
});

test('act：wait_for selector / text / 缺失 / 超时与异常', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf();

  const bySelector = await session.act({
    kind: 'wait_for',
    selector: '#app',
    timeoutMs: 100,
  });
  assert.equal(bySelector.ok, true);
  assert.match(bySelector.output, /visible #app/u);
  assert.deepEqual(stub.page.locators[0]?.locator.waits, [{ state: 'visible', timeout: 100 }]);

  const byText = await session.act({ kind: 'wait_for', text: 'done' });
  assert.equal(byText.ok, true);
  assert.match(byText.output, /visible text done/u);
  assert.deepEqual(stub.page.texts[0]?.locator.waits, [{ state: 'visible', timeout: 5_000 }]);

  const missing = await session.act({ kind: 'wait_for' });
  assert.equal(missing.ok, false);
  assert.match(missing.output, /需要 selector 或 text/u);

  stub.page.locatorErrors.wait = new Error('Timeout 1ms exceeded');
  const timedOut = await session.act({ kind: 'wait_for', selector: '#slow' });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.output, /Timeout/u);
  stub.page.locatorErrors.wait = undefined;

  await session.close();
});

test('act：aria_snapshot / console / network / 未知动作', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf();

  const snapshot = await session.act({ kind: 'aria_snapshot' });
  assert.equal(snapshot.ok, true);
  assert.match(snapshot.output, /button "Save"/u);
  assert.equal(stub.page.locators[0]?.selector, 'body');

  const emptyConsole = await session.act({ kind: 'console' });
  assert.match(emptyConsole.output, /无 console 输出/u);
  const emptyNetwork = await session.act({ kind: 'network' });
  assert.match(emptyNetwork.output, /无失败请求/u);

  stub.page.emit('console', { type: () => 'log', text: () => 'hello' });
  stub.page.emit('pageerror', new Error('boom'));
  stub.page.emit('requestfailed', {
    method: () => 'GET',
    url: () => 'https://broken.example/',
    failure: () => ({ errorText: 'ECONNRESET' }),
  });
  stub.page.emit('requestfailed', {
    method: () => 'POST',
    url: () => 'https://broken2.example/',
    failure: () => null,
  });
  stub.page.emit('response', { status: () => 204, url: () => 'https://ok.example/' });
  stub.page.emit('response', { status: () => 500, url: () => 'https://bad.example/' });

  const consoleText = await session.act({ kind: 'console' });
  assert.match(consoleText.output, /\[log\] hello/u);
  assert.match(consoleText.output, /\[pageerror\] boom/u);
  const networkText = await session.act({ kind: 'network' });
  assert.match(networkText.output, /GET https:\/\/broken\.example\/ ECONNRESET/u);
  assert.match(networkText.output, /POST https:\/\/broken2\.example\/ /u);
  assert.match(networkText.output, /500 https:\/\/bad\.example\//u);
  assert.doesNotMatch(networkText.output, /204/u);

  const unknown = await session.act({ kind: 'bogus' as unknown as 'goto' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.output, /不支持的浏览器动作/u);

  await session.close();
});

test('观测有界：超过 100 条丢最早的一条', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf();
  await session.act({ kind: 'console' });
  for (let index = 0; index < 105; index += 1) {
    stub.page.emit('console', {
      type: () => 'log',
      text: () => `line-${String(index)}`,
    });
  }
  const output = await session.act({ kind: 'console' });
  const lines = output.output.split('\n');
  // R5/p23-4：条数上限与 CDP 侧同口径（`BrowserObservationLimits.MAX_ENTRIES`，旧实现是各自 100/80）。
  assert.equal(lines.length, BrowserObservationLimits.MAX_ENTRIES);
  assert.match(lines[0] ?? '', /line-25/u);
  assert.match(lines[BrowserObservationLimits.MAX_ENTRIES - 1] ?? '', /line-104/u);
  await session.close();
});

test('act：缺省超时（未配置 actionTimeoutMs）与 goto 缺 url', async () => {
  const stub = new PlaywrightStub().install();
  const session = new PlaywrightBrowserSession({ executablePath: '/fake/chrome' });

  const noUrl = await session.act({ kind: 'goto' });
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.output, /导航地址不能为空/u);

  const gotoDefault = await session.act({ kind: 'goto', url: 'data:text/html,d' });
  assert.equal(gotoDefault.ok, true);
  const clickDefault = await session.act({ kind: 'click', selector: '#go' });
  assert.equal(clickDefault.ok, true);
  const typeDefault = await session.act({ kind: 'type', selector: '#q', text: 'x' });
  assert.equal(typeDefault.ok, true);

  await session.close();
  assert.equal(stub.page.navigations.length, 1);
});

test('ensurePage：找不到 Chrome 时抛错（不加载 playwright-core）', async () => {
  const locate = vi.spyOn(ChromeLocator, 'locate').mockReturnValue({ executable: null, searched: [] });
  const stub = new PlaywrightStub().install();
  const session = new PlaywrightBrowserSession({});
  await assert.rejects(session.act({ kind: 'console' }), /未找到 Chrome\/Edge/u);
  assert.equal(stub.browser.launchOptions.length, 0);
  locate.mockRestore();
  await session.close();
});

test('ensurePage：launch 失败向上抛；newContext 失败关闭已启动浏览器并可重试', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf();

  stub.launchError = new Error('launch-crashed');
  await assert.rejects(session.act({ kind: 'console' }), /launch-crashed/u);
  stub.launchError = undefined;

  stub.browser.newContextError = new Error('context-failed');
  const close = vi.spyOn(stub.browser, 'close').mockRejectedValueOnce(new Error('already closed'));
  await assert.rejects(session.act({ kind: 'console' }), /context-failed/u);
  assert.equal(close.mock.calls.length, 1);
  close.mockRestore();
  await assert.rejects(session.act({ kind: 'console' }), /context-failed/u);
  assert.equal(stub.browser.closes, 1);

  stub.browser.newContextError = undefined;
  const ok = await session.act({ kind: 'console' });
  assert.equal(ok.ok, true);
  await session.close();
});

test('ensurePage：页面复用（连续动作只启动一次）', async () => {
  const stub = new PlaywrightStub().install();
  const session = sessionOf();
  await session.act({ kind: 'console' });
  await session.act({ kind: 'network' });
  assert.equal(stub.browser.launchOptions.length, 1);
  assert.equal(stub.browser.contextViewports[0]?.width, 1280);
  await session.close();
});

test('close：未启动时安全；启动后上下文与浏览器都关闭且幂等', async () => {
  const stub = new PlaywrightStub().install();
  const unstarted = sessionOf();
  await unstarted.close();
  await unstarted.close();

  const session = sessionOf();
  await session.act({ kind: 'console' });
  await session.close();
  assert.equal(stub.browser.contexts[0]?.closes, 1);
  assert.equal(stub.browser.closes, 1);
  await session.close();
  assert.equal(stub.browser.closes, 1);
});

test('CR5/R5-p23-3：显式 chromiumSandbox:false 才追加 --no-sandbox', async () => {
  const stub = new PlaywrightStub().install();
  stub.page.png = PNG_2X3;
  const session = sessionOf({ chromiumSandbox: false });
  await session.screenshot({ url: 'data:text/html,<h1>x</h1>', width: 320, height: 200, fullPage: false, waitMs: 0 });
  assert.ok(stub.browser.launchOptions[0]?.args.includes('--no-sandbox'));
  await session.close();
});
