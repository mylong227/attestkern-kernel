/**
 * 浏览器**页面内请求**守卫（2026-11-08 收口）。
 *
 * ## 为什么需要它
 *
 * `BrowserNavigationGuard` 只判**这一次导航的目标 URL**。页面加载后由 JS / `<img>` / `<script>` /
 * `fetch()` / meta-refresh 发起的请求完全绕过它：模型可以导航到一个公网页面，页面脚本再去
 * 访问 `http://169.254.169.254/` 或内网服务，内容经截图/AX 树回灌——`web_fetch` 被封死的
 * 地方，浏览器仍是全功能读通道。
 *
 * ## 怎么闭合（两种引擎各一条）
 *
 *  - **CDP**：`Fetch.enable`（Request 阶段）→ 每个请求在 `Fetch.requestPaused` 被拦下，
 *    过同一套 egress 判定后 `Fetch.continueRequest` 或 `Fetch.failRequest(BlockedByClient)`；
 *  - **Playwright**：`page.route(<全量 URL 模式>)` + `route.continue()/route.abort('blockedbyclient')`。
 *
 * 两侧共用 {@link BrowserNavigationGuard} 的判定（协议白名单 + 字面量 + DNS 解析），
 * 不另写一套 SSRF 规则。非网络 scheme（`data:` / `blob:` / `about:`）放行——它们不产生
 * 出站连接；`file:` 等本地 scheme 一律拒绝（浏览器会把本地文件渲染进截图）。
 *
 * ## 失败语义
 *
 *  - 判定抛错（DNS 异常等）⇒ **拒绝**该请求（fail-closed），绝不「先放行再说」；
 *  - `Fetch.enable` 不可用（老浏览器/裁剪版）⇒ 返回 false 并如实上报，导航层守卫仍然生效；
 *  - 每个 URL 的判定结果在**单个会话内**缓存（同一页面的重复子资源不做重复 DNS），
 *    缓存上限 {@link BrowserRequestGuard.MAX_CACHED_URLS}，超限清空。
 */
import { log } from '../../util/logger.ts';
import type { CdpClient } from './cdpClient.ts';
import type { BrowserNavigationGuard } from './browserNavigationGuard.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** `Fetch.requestPaused` 事件参数（只取本类需要的字段）。 */
interface FetchRequestPaused {
  readonly requestId?: unknown;
  readonly request?: { readonly url?: unknown };
  readonly resourceType?: unknown;
}

/** Playwright route 的最小面（真实类型来自 playwright-core，这里只声明确实用到的方法）。 */
export interface PlaywrightRouteLike {
  request(): { url(): string };
  continue(): Promise<void>;
  abort(errorCode?: string): Promise<void>;
}

/** Playwright page 的最小面（`route` 在真实 Page 上一定存在；可选只为旧版本兜底）。 */
export interface PlaywrightRouteCapablePage {
  route?(
    url: string,
    handler: (route: PlaywrightRouteLike) => void | Promise<void>,
  ): Promise<void> | void;
}

/** 浏览器页面内请求守卫（CDP Fetch / Playwright route 共用一个判定面）。 */
export class BrowserRequestGuard {
  /** 单会话 URL 判定缓存上限（超出即清空，避免长会话无界增长）。 */
  public static readonly MAX_CACHED_URLS = 1024;

  /** 每个 URL 的判定结果（undefined = 允许）。 */
  private readonly verdicts = new Map<string, string | undefined>();

  /**
   * @param navigation 导航守卫（协议白名单 + egress/SSRF 判定）。
   */
  public constructor(private readonly navigation: BrowserNavigationGuard) {}

  /**
   * 在 CDP 会话上启用请求拦截。
   *
   * @param client CDP 客户端。
   * @param sessionId 页面会话 ID（flat 会话）。
   * @returns 启用成功返回 `true`；`Fetch` 域不可用返回 `false`（导航层守卫仍生效）。
   */
  public async attachCdp(client: CdpClient, sessionId: string | undefined): Promise<boolean> {
    const detach = client.on('Fetch.requestPaused', (params) => {
      void this.handleCdpPaused(client, sessionId, params);
    });
    try {
      await client.send(
        'Fetch.enable',
        { patterns: [{ urlPattern: '*', requestStage: 'Request' }] },
        sessionId,
      );
      return true;
    } catch (error) {
      detach();
      log.warn('browser.fetch_guard_unavailable', {
        error: error instanceof Error ? error.message : String(error),
        hint: KernelTexts.get('browserRequestGuard.attachCdp.hint.1'),
      });
      return false;
    }
  }

  /**
   * 在 Playwright 页面上启用请求拦截。
   *
   * @param page 页面（`route` 可用时）。
   * @returns 启用成功返回 `true`；`route` 不可用返回 `false`。
   */
  public async attachPlaywright(page: PlaywrightRouteCapablePage): Promise<boolean> {
    if (page.route === undefined) {
      log.warn('browser.route_guard_unavailable', {
        hint: KernelTexts.get('browserRequestGuard.attachPlaywright.hint.1'),
      });
      return false;
    }
    await page.route('**/*', async (route) => {
      const url = route.request().url();
      const reason = await this.verdictOf(url);
      if (reason !== undefined) {
        log.warn('browser.request.blocked', { url, reason });
        await route.abort('blockedbyclient').catch(() => undefined);
        return;
      }
      await route.continue().catch(() => undefined);
    });
    return true;
  }

  /**
   * 判定一个页面内请求是否放行（供判据直接调用）。
   *
   * @param url 请求 URL（模型/页面可控的不可信输入）。
   * @returns 允许返回 undefined；拒绝返回原因。
   */
  public async verdictOf(url: string): Promise<string | undefined> {
    if (this.verdicts.has(url)) return this.verdicts.get(url);
    let reason: string | undefined;
    try {
      reason = await this.navigation.denyReasonForRequest(url);
    } catch (error) {
      // 判定自身异常一律按拒绝处理（fail-closed）：DNS 故障不能变成「放行」。
      reason = KernelTexts.get('browserRequestGuard.verdictOf.text.1', { arg0: String(error instanceof Error ? error.message : String(error)) });
    }
    if (this.verdicts.size >= BrowserRequestGuard.MAX_CACHED_URLS) this.verdicts.clear();
    this.verdicts.set(url, reason);
    return reason;
  }

  /**
   * 处理一条 CDP 拦截请求（never throws：异常也必须给请求一个终态，否则页面挂死）。
   *
   * @param client CDP 客户端。
   * @param sessionId 页面会话 ID。
   * @param params `Fetch.requestPaused` 参数。
   * @returns 无返回值。
   */
  private async handleCdpPaused(
    client: CdpClient,
    sessionId: string | undefined,
    params: unknown,
  ): Promise<void> {
    const paused = params as FetchRequestPaused;
    const requestId = typeof paused.requestId === 'string' ? paused.requestId : undefined;
    const url = typeof paused.request?.url === 'string' ? paused.request.url : '';
    if (requestId === undefined) return;
    let reason: string | undefined;
    try {
      reason = await this.verdictOf(url);
    } catch (error) {
      reason = KernelTexts.get('browserRequestGuard.handleCdpPaused.text.1', { arg0: String(error instanceof Error ? error.message : String(error)) });
    }
    try {
      if (reason !== undefined) {
        log.warn('browser.request.blocked', { url, reason });
        await client.send(
          'Fetch.failRequest',
          { requestId, errorReason: 'BlockedByClient' },
          sessionId,
        );
      } else {
        await client.send('Fetch.continueRequest', { requestId }, sessionId);
      }
    } catch (error) {
      // 会话关闭/请求已消失：无法再给终态，记录但不抛（事件回调不该打崩进程）。
      log.warn('browser.request.settle_failed', {
        url,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
