/**
 * 浏览器会话：启动 headless Chromium、打开页面、截图。
 *
 * 这是 E1（CDP 截图）从**测试脚本**提升为**产品能力**后的执行体：
 * 原先它只存在于 `web/test/browserHarness.mjs`（测试专用、每次拉起一次），
 * 现在被 `browser_screenshot` 工具复用，并且**跨调用复用同一个浏览器**
 * ——每次调用都冷启一个 Chromium 要几秒，对「改完前端看一眼」这种高频动作太贵。
 *
 * ## 三条硬约束
 *
 * 1. **不能挂死**：每个 await 都有界（启动超时、导航等待超时、命令超时三层）。
 * 2. **不能泄漏进程**：无论成功失败，`close()` 幂等且总会被调用；
 *    启动中途失败也要把已 spawn 的子进程收掉。
 * 3. **不能污染宿主**：用户数据目录是本进程独占的临时目录，用完删除。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserActionPort } from '../../../contracts/ports/tool/browserAction/browserActionPort.ts';
import type { BrowserActionRequest } from '../../../contracts/ports/tool/browserAction/browserActionRequest.ts';
import type { BrowserActionResult } from '../../../contracts/ports/tool/browserAction/browserActionResult.ts';
import { ImageProbe } from '../../util/imageProbe.ts';
import { runtimeLimits } from '../../util/runtimeLimits.ts';
import { BrowserNavigationGuard } from './browserNavigationGuard.ts';
import { BrowserObservations } from './browserObservations.ts';
import { BrowserRequestGuard } from './browserRequestGuard.ts';
import type { ChromeProcessLike } from "./browserSession/chromeProcessLike.ts";
import { CdpBrowserActions } from './cdpBrowserActions.ts';
import { CdpClient } from './cdpClient.ts';
import { ChromeLocator } from './chromeLocator.ts';
import type { ChromeProcessOptions } from './chromeProcess.ts';
import { ChromeProcess } from './chromeProcess.ts';
export type { BrowserSessionOptions } from "./browserSession/browserSessionOptions.ts";
export type { ChromeProcessLike } from "./browserSession/chromeProcessLike.ts";
export type { ScreenshotRequest } from "./browserSession/screenshotRequest.ts";
export type { ScreenshotResult } from "./browserSession/screenshotResult.ts";

import type { ScreenshotRequest } from "./browserSession/screenshotRequest.ts";
import type { ScreenshotResult } from "./browserSession/screenshotResult.ts";
import type { BrowserSessionOptions } from "./browserSession/browserSessionOptions.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 可复用的 headless Chromium 会话（CDP）。
 *
 * **默认引擎已是 Playwright**（`PlaywrightBrowserSession`）；本类降级为：
 * ① `ATTESTKERN_BROWSER_ENGINE=cdp` 的显式回退；② Playwright 不可用/启动失败时的自动回退。
 * 保留它是因为 CDP 零依赖、启动路径短，且已有成熟判据；新功能优先加在 Playwright 引擎。
 */
export class BrowserSession implements BrowserActionPort {
  /** 默认等待加载事件的超时（`defaults/limits.json` 的 `browser.loadTimeoutMs`）。 */
  public static readonly DEFAULT_LOAD_TIMEOUT_MS = runtimeLimits.defaults().browser.loadTimeoutMs;

  /** CDP 客户端（首次截图时建立）。 */
  private client: CdpClient | undefined;

  /** 浏览器子进程（首次截图时建立）。 */
  private process: ChromeProcessLike | undefined;

  /** 页面会话 id（`Target.attachToTarget` 得到）。 */
  private pageSessionId: string | undefined;

  /** 本会话自建的用户数据目录（close 时删除；外部传入的不动）。 */
  private ownedUserDataDir: string | undefined;

  /** 进行中的启动 Promise（并发调用共享一次启动）。 */
  private starting: Promise<void> | undefined;

  /** 是否已关闭。 */
  private closed = false;

  /** console / 失败网络观测（由本类订阅，动作执行体读取）。 */
  private readonly observations = new BrowserObservations();

  /** 导航出站守卫（DNS rebinding / 内网 / 云元数据 / file: 协议统一在此拒绝）。 */
  private readonly navigation: BrowserNavigationGuard;

  /** 页面内请求守卫（CDP Fetch 域；会话期常驻）。 */
  private readonly requests: BrowserRequestGuard;

  public constructor(private readonly options: BrowserSessionOptions = {}) {
    this.navigation = new BrowserNavigationGuard(
      options.ssrf === undefined ? {} : { ssrf: options.ssrf },
    );
    this.requests = new BrowserRequestGuard(this.navigation);
  }

  /**
   * 打开页面并截图。
   *
   * @param request 截图请求。
   * @returns 截图结果（含实际尺寸与最终地址）。
   */
  public async screenshot(request: ScreenshotRequest): Promise<ScreenshotResult> {
    await this.ensureSession();
    const client = this.requireClient();
    const session = this.requireSession();
    await client.send(
      'Emulation.setDeviceMetricsOverride',
      { width: request.width, height: request.height, deviceScaleFactor: 1, mobile: false },
      session,
    );
    await client.send('Page.enable', {}, session);
    const finalUrl = await this.navigate(client, session, request);
    const png = await this.capture(client, session, request.fullPage);
    const probed = ImageProbe.probe(png, '.png');
    return {
      png,
      width: probed?.width ?? request.width,
      height: probed?.height ?? request.height,
      finalUrl,
      title: await this.title(client, session),
    };
  }
  /**
   * 执行一个浏览器动作（CDP 版回退，ACT-01）。
   *
   * 这是 `browser_act` 在 **Playwright 不可用/启动失败**时的回退路径：语义比 Playwright
   * 弱（没有 actionability 自动等待、iframe 穿透），但覆盖 goto/click/type/press/scroll/
   * wait_for/aria_snapshot/console/network 九个动作，保证 optional 依赖缺失时工具仍可用。
   * @param request 动作请求。
   * @returns 动作结果（可恢复失败为 ok:false + 可读原因）。
   */
  public async act(request: BrowserActionRequest): Promise<BrowserActionResult> {
    // R4/p20-6：已取消的会话不再启动动作。
    request.signal?.throwIfAborted();
    await this.ensureSession();
    const client = this.requireClient();
    const session = this.requireSession();
    return await new CdpBrowserActions({
      client,
      session,
      navigate: (url, waitMs, signal) => this.navigateTo(client, session, url, waitMs, signal),
      observations: this.observations,
    }).act(request);
  }

  /**
   * 关闭会话：断开 CDP、结束浏览器、删除自建的用户数据目录。幂等。
   *
   * @returns 关闭完成。
   */
  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      if (this.client !== undefined && this.pageSessionId !== undefined) {
        await this.client.send('Page.close', {}, this.pageSessionId);
      }
    } catch {
      // 关闭期的协议失败无所谓——下面照样杀进程。
    }
    this.client?.close();
    this.client = undefined;
    this.pageSessionId = undefined;
    this.process?.kill();
    this.process = undefined;
    const owned = this.ownedUserDataDir;
    this.ownedUserDataDir = undefined;
    if (owned !== undefined) {
      // Windows 上浏览器刚退出时 profile 目录可能仍被短暂占用，删不掉不算错误。
      try {
        rmSync(owned, { recursive: true, force: true, maxRetries: 3 });
      // 平台/竞态边界：Windows 上浏览器刚退出时 profile 目录可能仍被短暂占用；
      // 该 catch 只在占用未释放时触发（进程内不可稳定构造）。
      /* v8 ignore next 3 */
      } catch {
        /* best-effort */
      }
    }
  }

  /**
   * 确保浏览器已启动且页面会话已建立（并发调用共享同一次启动）。
   *
   * @returns 启动完成。
   */
  private async ensureSession(): Promise<void> {
    if (this.closed) {
      throw new AttestError(ErrorCode.NOT_READY, `浏览器会话已关闭`);
    }
    if (this.client !== undefined && this.pageSessionId !== undefined) {
      return;
    }
    this.starting ??= this.startSession();
    try {
      await this.starting;
    } finally {
      this.starting = undefined;
    }
  }

  /**
   * 真启动：定位可执行文件 → 拉起 → 连浏览器端点 → 建页并附着。
   *
   * 三处平台细节（定位 / 起进程 / 连 CDP）都经可注入接缝，缺省即真实实现；
   * 这样「找不到浏览器」「CDP 连不上」这些**最常见的线上失败**能在单测里被确定性地覆盖，
   * 而不是只能靠一台装了 Chrome 的机器去碰运气。
   *
   * @returns 启动完成。
   */
  private async startSession(): Promise<void> {
    const locate = this.options.locate ?? ChromeLocator.locate;
    const lookup = locate({ explicit: this.options.chromePath });
    if (lookup.executable === null) {
      throw new AttestError(ErrorCode.NOT_FOUND, 
        `未找到 Chrome/Edge 可执行文件。可用 CHROME_PATH 环境变量指定绝对路径后重试。` +
          `已尝试：${String(lookup.searched.slice(0, 8).join(' / '))}${String(lookup.searched.length > 8 ? ' …' : '')}`,
      );
    }
    const userDataDir = this.options.userDataDir ?? mkdtempSync(join(tmpdir(), 'attestkern-chrome-'));
    if (this.options.userDataDir === undefined) {
      this.ownedUserDataDir = userDataDir;
    }
    const createProcess =
      this.options.createProcess ??
      ((processOptions: ChromeProcessOptions): ChromeProcessLike =>
        new ChromeProcess(processOptions));
    const chrome = createProcess({
      executable: lookup.executable,
      userDataDir,
      ...(this.options.launchTimeoutMs !== undefined
        ? { launchTimeoutMs: this.options.launchTimeoutMs }
        : {}),
    });
    this.process = chrome;
    try {
      const launched = await chrome.launch();
      const client = await this.connectCdp(launched.webSocketUrl);
      this.client = client;
      const target = (await client.send('Target.createTarget', { url: 'about:blank' })) as {
        targetId?: unknown;
      };
      const targetId = target.targetId;
      if (typeof targetId !== 'string') {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, `CDP Target.createTarget 未返回 targetId`);
      }
      const attached = (await client.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      })) as { sessionId?: unknown };
      if (typeof attached.sessionId !== 'string') {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, `CDP Target.attachToTarget 未返回 sessionId`);
      }
      this.pageSessionId = attached.sessionId;
      // ACT-01：console/network 观测。启用域失败不应让整个会话启动失败（老浏览器/裁剪版），
      // 但成功时观测数据必须真实可得。
      await client.send('Runtime.enable', {}, this.pageSessionId).catch(() => undefined);
      await client.send('Network.enable', {}, this.pageSessionId).catch(() => undefined);
      // 2026-11-08：页面内请求也过 egress 守卫（此前只守导航目标，页面脚本可绕道内网）。
      await this.requests.attachCdp(client, this.pageSessionId);
      client.on('Runtime.consoleAPICalled', (params) => this.observations.console(params));
      client.on('Network.loadingFailed', (params) => this.observations.networkFailure(params));
      client.on('Network.responseReceived', (params) => this.observations.networkStatus(params));
    } catch (error) {
      // 启动中途失败也必须收干净：否则每失败一次就漏一个 Chromium 进程。
      await this.close();
      this.closed = false;
      throw error;
    }
  }

  /**
   * 建立 CDP 连接（缺省真实连接，测试可注入假连接）。
   *
   * @param url DevTools 浏览器级 WebSocket 端点。
   * @returns 已连接的 CDP 客户端。
   */
  private async connectCdp(url: string): Promise<CdpClient> {
    const injected = this.options.connectCdp;
    if (injected !== undefined) {
      return await injected(url);
    }
    const client = new CdpClient(
      this.options.timeoutMs !== undefined ? { timeoutMs: this.options.timeoutMs } : {},
    );
    await client.connect(url);
    return client;
  }

  /**
   * 导航并等待加载（事件优先，超时兜底）。
   *
   * 事件先订阅再导航——反过来的话，快页面会在订阅之前就发完 `loadEventFired`，
   * 于是永远等不到。但**等不到不代表失败**：超时后照常继续截图（拿到的可能是
   * 部分渲染的页面，这比直接报「超时」对「看一眼页面长什么样」的诉求更有用）。
   *
   * @param client CDP 客户端。
   * @param session 页面会话 id。
   * @param request 截图请求（提供 url）。
   * @returns 导航后的最终地址。
   */
  private async navigate(
    client: CdpClient,
    session: string,
    request: ScreenshotRequest,
  ): Promise<string> {
    return await this.navigateTo(client, session, request.url, request.waitMs);
  }

  /**
   * 导航到指定 URL 并等待 load（事件优先、超时兜底）。
   * @param client CDP 客户端。
   * @param session 页面会话 id。
   * @param url 目标地址。
   * @param waitMs 加载后再等待的毫秒数。
   * @param signal 取消信号（可选；R4/p20-6：等待循环据此中止）。
   * @returns 导航后的最终地址。
   */
  private async navigateTo(
    client: CdpClient,
    session: string,
    url: string,
    waitMs: number,
    signal?: AbortSignal | undefined,
  ): Promise<string> {
    // 出站守卫（2026-11-07 审计 P0）：先于一切 CDP 动作拒绝内网/元数据/file: 目标——
    // 浏览器是 fetch 之外的第二条读通道，不能只靠协议字面量。
    const denied = await this.navigation.denyReasonOf(url);
    if (denied !== undefined) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, denied);
    }
    let loaded = false;
    const off = client.on('Page.loadEventFired', () => {
      loaded = true;
    });
    try {
      signal?.throwIfAborted();
      await client.send('Page.navigate', { url }, session);
      const timeoutMs = this.options.loadTimeoutMs ?? BrowserSession.DEFAULT_LOAD_TIMEOUT_MS;
      const deadline = Date.now() + timeoutMs;
      while (!loaded && Date.now() < deadline) {
        // R4/p20-6：等待循环每轮都检查取消（否则导航期间按 Stop 仍要等满 loadTimeoutMs）。
        signal?.throwIfAborted();
        await BrowserSession.sleep(50);
      }
      if (waitMs > 0) {
        await BrowserSession.sleep(waitMs);
      }
    } finally {
      off();
    }
    return await this.evaluate(client, session, 'location.href');
  }

  /**
   * 抓取截图并解码。
   *
   * @param client CDP 客户端。
   * @param session 页面会话 id。
   * @param fullPage 是否截整页。
   * @returns PNG 字节。
   */
  private async capture(client: CdpClient, session: string, fullPage: boolean): Promise<Buffer> {
    const result = (await client.send(
      'Page.captureScreenshot',
      fullPage ? { format: 'png', captureBeyondViewport: true } : { format: 'png' },
      session,
    )) as { data?: unknown };
    if (typeof result.data !== 'string' || result.data === '') {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `CDP Page.captureScreenshot 未返回图像数据`);
    }
    return Buffer.from(result.data, 'base64');
  }

  /**
   * 取页面标题（取不到不报错——标题只是元数据）。
   *
   * @param client CDP 客户端。
   * @param session 页面会话 id。
   * @returns 标题；失败为空串。
   */
  private async title(client: CdpClient, session: string): Promise<string> {
    try {
      return await this.evaluate(client, session, 'document.title');
    } catch {
      return '';
    }
  }

  /**
   * 在页面上下文求值一个返回字符串的表达式。
   *
   * @param client CDP 客户端。
   * @param session 页面会话 id。
   * @param expression 表达式（本类只传字面量，不接受外部拼接）。
   * @returns 字符串结果；非字符串时为空串。
   */
  private async evaluate(client: CdpClient, session: string, expression: string): Promise<string> {
    const result = (await client.send(
      'Runtime.evaluate',
      { expression, returnByValue: true },
      session,
    )) as { result?: { value?: unknown } };
    const value = result.result?.value;
    return typeof value === 'string' ? value : '';
  }

  /**
   * 取已建立的客户端；未建立即抛错（调用方须先 `ensureSession`）。
   *
   * @returns CDP 客户端。
   */
  private requireClient(): CdpClient {
    if (this.client === undefined) {
      throw new AttestError(ErrorCode.NOT_READY, `浏览器会话尚未建立`);
    }
    return this.client;
  }

  /**
   * 取出当前页面会话 ID，未建立则抛错（由 {@link ensureSession} 保证存在）。
   *
   * @returns 页面会话 ID。
   */
  private requireSession(): string {
    if (this.pageSessionId === undefined) {
      throw new AttestError(ErrorCode.NOT_READY, `浏览器页面会话尚未建立`);
    }
    return this.pageSessionId;
  }

  /**
   * 睡眠指定毫秒。
   *
   * @param ms 毫秒数。
   * @returns 到点后 resolve。
   */
  private static sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
  }
}
