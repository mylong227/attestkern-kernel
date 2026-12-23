import { createRequire } from 'node:module';
import type { BrowserActionPort } from '../../../contracts/ports/tool/browserAction/browserActionPort.ts';
import type { BrowserActionRequest } from '../../../contracts/ports/tool/browserAction/browserActionRequest.ts';
import type { BrowserActionResult } from '../../../contracts/ports/tool/browserAction/browserActionResult.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { ImageProbe } from '../../util/api/content.ts';
import { runtimeLimits } from '../../util/api/limits.ts';
import { BrowserNavigationGuard } from './browserNavigationGuard.ts';
import { BrowserAbort } from './browserAbort.ts';
import { BrowserObservationLimits } from './browserObservationLimits.ts';
import {
BrowserRequestGuard,
type PlaywrightRouteCapablePage,
} from './browserRequestGuard.ts';
import type { ScreenshotRequest, ScreenshotResult } from './browserSession.ts';
import { chromeLocator } from './chromeLocator.ts';
import type { PlaywrightConsoleMessage } from "./playwrightBrowserSession/playwrightConsoleMessage.ts";
import type { PlaywrightResponse } from "./playwrightBrowserSession/playwrightResponse.ts";
import type { PlaywrightPage } from "./playwrightBrowserSession/playwrightPage.ts";
import type { PlaywrightContext } from "./playwrightBrowserSession/playwrightContext.ts";
import type { PlaywrightBrowser } from "./playwrightBrowserSession/playwrightBrowser.ts";
import type { PlaywrightBrowserSessionOptions } from "./playwrightBrowserSession/playwrightBrowserSessionOptions.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 默认动作超时（毫秒；`defaults/limits.json` 的 `browser.actionTimeoutMs`）。 */
const DEFAULT_TIMEOUT_MS = runtimeLimits.defaults().browser.actionTimeoutMs;
/** 默认页面加载超时（毫秒；`browser.loadTimeoutMs`）。 */
const DEFAULT_LOAD_TIMEOUT_MS = runtimeLimits.defaults().browser.loadTimeoutMs;
export type { PlaywrightBrowserSessionOptions } from "./playwrightBrowserSession/playwrightBrowserSessionOptions.ts";

/**
 * 浏览器动作的 Playwright 默认引擎（ACT-01，2026-10-20）。
 *
 * 为什么是默认：Playwright 的 actionability（元素可见/可点/稳定）、自动等待、iframe/shadow DOM
 * 语义是商用交互验证的底线；`playwright-core` 约 13MB 但复用本机 Chrome（不下载浏览器）。
 * `BrowserScreenshotTool` 在启动失败时回退 CDP；`browser_act` 不再保留 CDP 动作实现。
 */
export class PlaywrightBrowserSession implements BrowserActionPort {
  /** 浏览器实例（懒启动）。 */
  private browser: PlaywrightBrowser | undefined;
  /** 浏览器上下文（独立 cookie/存储）。 */
  private context: PlaywrightContext | undefined;
  /** 当前页面。 */
  private page: PlaywrightPage | undefined;
  /** 最近 console 输出（有界）。 */
  private readonly consoleLines: string[] = [];
  /** 最近失败网络请求（有界）。 */
  private readonly networkFailures: string[] = [];

  /** 导航出站守卫（DNS rebinding / 内网 / 云元数据 / file: 协议统一在此拒绝）。 */
  private readonly navigation: BrowserNavigationGuard;

  /** 页面内请求守卫（Playwright route；page 复用期间常驻）。 */
  private readonly requests: BrowserRequestGuard;

  /**
   * @param options 浏览器可执行文件/headless 选项。
   */
  public constructor(private readonly options: PlaywrightBrowserSessionOptions = {}) {
    this.navigation = new BrowserNavigationGuard(
      options.ssrf === undefined ? {} : { ssrf: options.ssrf },
    );
    this.requests = new BrowserRequestGuard(this.navigation);
  }

  /**
   * 执行一个浏览器动作。
   * @param request 动作请求。
   * @returns 动作结果（可恢复失败为 ok:false + 可读原因）。
   */
  public async act(request: BrowserActionRequest): Promise<BrowserActionResult> {
    // R4/p20-6：已取消的会话不再启动动作（排队/前一个动作之后按 Stop 的场景）。
    request.signal?.throwIfAborted();
    // 启动失败必须向上抛：BrowserActTool 据此回退 CDP；动作级失败仍在下面转成 ok:false。
    const page = await this.ensurePage();
    try {
      switch (request.kind) {
        case 'goto':
          return await this.goto(page, request);
        case 'click':
          return await this.click(page, request);
        case 'type':
          return await this.type(page, request);
        case 'press':
          return await this.press(page, request);
        case 'scroll':
          return await this.scroll(page, request);
        case 'wait_for':
          return await this.waitFor(page, request);
        case 'aria_snapshot':
          // R5/p23-4：页面可控文本不得无界常驻（与 CDP 侧同口径截断）。
          return {
            ok: true,
            output: BrowserObservationLimits.clampSnapshot(
              await page.locator('body').ariaSnapshot(),
            ),
          };
        case 'console':
          return { ok: true, output: this.consoleLines.join('\n') || `（无 console 输出）` };
        case 'network':
          return { ok: true, output: this.networkFailures.join('\n') || `（无失败请求）` };
        default:
          return { ok: false, output: `不支持的浏览器动作：${String(request.kind)}` };
      }
    } catch (error) {
      // 取消不是动作失败：原样上抛，由上层取消分类收尾（R4/p20-6）。
      BrowserAbort.rethrowIfCancellation(error);
      return { ok: false, output: ErrorMessage.of(error) };
    }
  }

  /**
   * 截图（与 `BrowserSession` 的 `ScreenshotSession` 结构化兼容）。
   * @param request 截图请求。
   * @returns PNG + 实际尺寸 + 最终地址/标题。
   */
  public async screenshot(request: ScreenshotRequest): Promise<ScreenshotResult> {
    // 2026-11-12 审计 P1（M52）：导航守卫必须覆盖 screenshot——旧实现只在该类的 goto
    // 动作查 denyReasonOf，默认引擎的 screenshot 直读模型给的 URL（169.254.169.254
    // 元数据读取经截图回传，正是 2026-11-07 为 goto/CDP 修掉的同一 P0 形态）。
    const denied = await this.navigation.denyReasonOf(request.url);
    if (denied !== undefined) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, denied);
    }
    const page = await this.ensurePage();
    await page.setViewportSize({ width: request.width, height: request.height });
    await page.goto(request.url, {
      waitUntil: 'load',
      timeout: this.options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS,
    });
    if (request.waitMs > 0) await page.waitForTimeout(request.waitMs);
    const png = await page.screenshot({ fullPage: request.fullPage });
    const info = ImageProbe.probe(png);
    return {
      png,
      width: info?.width ?? request.width,
      height: info?.height ?? request.height,
      finalUrl: page.url(),
      title: await page.title(),
    };
  }

  /**
   * 关闭浏览器（幂等）。
   * @returns 无返回值。
   */
  public async close(): Promise<void> {
    await this.context?.close();
    await this.browser?.close();
    this.context = undefined;
    this.browser = undefined;
    this.page = undefined;
  }

  /**
   * 懒启动浏览器并接上观测。
   * @returns 已就绪页面。
   */
  private async ensurePage(): Promise<PlaywrightPage> {
    if (this.page !== undefined) return this.page;
    const chrome = chromeLocator.locate();
    const executablePath = this.options.executablePath ?? chrome.executable;
    if (executablePath === null) throw new AttestError(ErrorCode.NOT_FOUND, `未找到 Chrome/Edge，无法启动浏览器`);
    const require = createRequire(import.meta.url);
    const { chromium } = require('playwright-core') as {
      chromium: {
        launch(options: {
          executablePath: string;
          headless: boolean;
          args: string[];
        }): Promise<unknown>;
      };
    };
    this.browser = (await chromium.launch({
      executablePath,
      headless: this.options.headless ?? true,
      // 缺省启用 Chromium 沙箱；仅显式 chromiumSandbox:false 才降级（见选项注释）。
      args: [
        '--disable-dev-shm-usage',
        ...((this.options.chromiumSandbox ?? true) ? [] : ['--no-sandbox']),
      ],
    })) as PlaywrightBrowser;
    // 2026-11-12 审计 P2（M52）：newContext/newPage 失败必须关掉已启动的 browser——
    // 否则每次失败泄漏一个孤儿 Chromium，下一次 ensurePage 再起第二个。
    try {
      this.context = await this.browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await this.context.newPage();
      // 2026-11-08：页面内请求也过 egress 守卫（route 拦截子资源 / fetch / XHR）。
      await this.requests.attachPlaywright(page as unknown as PlaywrightRouteCapablePage);
      this.attachObservers(page);
      this.page = page;
      return page;
    } catch (error) {
      await this.browser.close().catch(() => undefined);
      this.browser = undefined;
      this.context = undefined;
      throw error;
    }
  }

  /**
   * 挂 console / pageerror / 失败请求观测。
   * @param page 页面实例。
   * @returns 无返回值。
   */
  private attachObservers(page: PlaywrightPage): void {
    page.on('console', (message: PlaywrightConsoleMessage) => {
      this.push(this.consoleLines, `[${message.type()}] ${message.text()}`);
    });
    page.on('pageerror', (error: Error) => {
      this.push(this.consoleLines, `[pageerror] ${error.message}`);
    });
    page.on('requestfailed', (request) => {
      this.push(
        this.networkFailures,
        `${request.method()} ${request.url()} ${request.failure()?.errorText ?? ''}`,
      );
    });
    page.on('response', (response: PlaywrightResponse) => {
      if (response.status() >= 400) {
        this.push(this.networkFailures, `${String(response.status())} ${response.url()}`);
      }
    });
  }

  /**
   * 保留有界观测（条数 + 单条字符；口径见 `BrowserObservationLimits`，R5/p23-4）。
   * @param lines 目标数组。
   * @param line 新行。
   * @returns 无返回值。
   */
  private push(lines: string[], line: string): void {
    BrowserObservationLimits.pushBounded(lines, line);
  }

  /**
   * goto。
   * @param page 页面实例。
   * @param request 动作请求。
   * @returns 动作结果。
   */
  private async goto(
    page: PlaywrightPage,
    request: BrowserActionRequest,
  ): Promise<BrowserActionResult> {
    const url = request.url ?? '';
    // 出站守卫（2026-11-07 审计 P0）：协议白名单 + SSRF/DNS 复核，替代旧的纯字面量正则。
    const denied = await this.navigation.denyReasonOf(url);
    if (denied !== undefined) return { ok: false, output: denied };
    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: request.timeoutMs ?? this.options.actionTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
    });
    const status = response === null ? 'no-response' : String(response.status());
    return { ok: true, output: `${page.url()} | ${await page.title()} | HTTP ${status}` };
  }

  /**
   * click（Playwright actionability）。
   * @param page 页面实例。
   * @param request 动作请求。
   * @returns 动作结果。
   */
  private async click(
    page: PlaywrightPage,
    request: BrowserActionRequest,
  ): Promise<BrowserActionResult> {
    if (request.selector === undefined || request.selector === '') {
      return { ok: false, output: `click 需要 selector` };
    }
    await page
      .locator(request.selector)
      .first()
      .click({
        timeout: request.timeoutMs ?? this.options.actionTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      });
    return { ok: true, output: `clicked ${request.selector}` };
  }

  /**
   * type（fill，触发 input/change）。
   * @param page 页面实例。
   * @param request 动作请求。
   * @returns 动作结果。
   */
  private async type(
    page: PlaywrightPage,
    request: BrowserActionRequest,
  ): Promise<BrowserActionResult> {
    if (request.selector === undefined || request.selector === '') {
      return { ok: false, output: `type 需要 selector` };
    }
    await page
      .locator(request.selector)
      .first()
      .fill(request.text ?? '', {
        timeout: request.timeoutMs ?? this.options.actionTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      });
    return { ok: true, output: `typed ${String((request.text ?? '').length)} chars` };
  }

  /**
   * press。
   * @param page 页面实例。
   * @param request 动作请求。
   * @returns 动作结果。
   */
  private async press(
    page: PlaywrightPage,
    request: BrowserActionRequest,
  ): Promise<BrowserActionResult> {
    await page.keyboard.press(request.key ?? 'Enter');
    return { ok: true, output: `pressed ${request.key ?? 'Enter'}` };
  }

  /**
   * scroll。
   * @param page 页面实例。
   * @param request 动作请求。
   * @returns 动作结果。
   */
  private async scroll(
    page: PlaywrightPage,
    request: BrowserActionRequest,
  ): Promise<BrowserActionResult> {
    await page.mouse.wheel(request.dx ?? 0, request.dy ?? 600);
    return {
      ok: true,
      output: `scrolled dx=${String(request.dx ?? 0)} dy=${String(request.dy ?? 600)}`,
    };
  }

  /**
   * wait_for（selector 或正文）。
   * @param page 页面实例。
   * @param request 动作请求。
   * @returns 动作结果。
   */
  private async waitFor(
    page: PlaywrightPage,
    request: BrowserActionRequest,
  ): Promise<BrowserActionResult> {
    const timeout = request.timeoutMs ?? 5_000;
    if (request.selector !== undefined && request.selector !== '') {
      await page
        .locator(request.selector)
        .first()
        .waitFor({
          state: 'visible',
          timeout,
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        });
      return { ok: true, output: `visible ${request.selector}` };
    }
    if (request.text !== undefined && request.text !== '') {
      await page
        .getByText(request.text)
        .first()
        .waitFor({
          state: 'visible',
          timeout,
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        });
      return { ok: true, output: `visible text ${request.text}` };
    }
    return { ok: false, output: `wait_for 需要 selector 或 text` };
  }
}
