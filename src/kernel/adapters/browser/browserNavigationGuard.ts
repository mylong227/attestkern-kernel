import type { SsrfOptions } from '../../../contracts/ports/security/ssrfOptions.ts';
import { EgressPolicy } from '../../security/egressPolicy.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 浏览器导航守卫选项。 */
export interface BrowserNavigationGuardOptions {
  /**
   * SSRF 选项（可选）：组合根从 `config.ssrfPolicy` 解析后注入；缺省走 EgressPolicy 的
   * env 判定 + 内置默认档（与 web_fetch 同一口径）。
   */
  readonly ssrf?: SsrfOptions | undefined;
}

/**
 * 浏览器导航的出站守卫（2026-11-07 审计 P0 收口）。
 *
 * ## 为什么必须有
 *
 * `web_fetch` 每跳都过 `EgressPolicy.checkAsync`（DNS 解析逐一判内网/云元数据），但浏览器
 * 工具此前只校验协议字面量：模型可用 `browser_act goto http://169.254.169.254/latest/meta-data`
 * 直达云元数据/内网，再经 aria_snapshot/截图把内容回灌——fetch 被封死的地方，浏览器是一条
 * 全功能读通道。
 *
 * ## 判定
 *
 * 1. 协议白名单：`http:` / `https:` / `data:`（`file:` 等本地协议一律拒绝——浏览器会把本地
 *    文件渲染进截图/AX 树，等于绕过 WorkspaceGuard）；
 * 2. http(s) 再走 `EgressPolicy.checkAsync`：同步段判字面量，异步段解析 DNS 并逐个 IP 判
 *    内网/元数据（DNS rebinding 与「白名单域名解析到私网」都覆盖）。
 *
 * ## 诚实边界
 *
 * 守卫只管**这次导航的目标 URL**。页面加载后经 JS/meta-refresh 发起的后续请求由
 * {@link BrowserRequestGuard}（CDP `Fetch` / Playwright `route`）逐条拦截；两者共用本类的
 * 协议白名单与 egress 判定（{@link BrowserNavigationGuard.denyReasonForRequest}），
 * 不另写一套 SSRF 规则。
 */
export class BrowserNavigationGuard {
  /**
   * @param options 出站选项（SSRF 策略注入点）。
   */
  public constructor(private readonly options: BrowserNavigationGuardOptions = {}) {}

  /**
   * 判定一个导航目标是否允许。
   *
   * @param rawUrl 目标地址（模型可控的不可信输入）。
   * @returns 允许时为 undefined；拒绝时给出可读原因。
   */
  public async denyReasonOf(rawUrl: string): Promise<string | undefined> {
    const url = rawUrl.trim();
    if (url === '') {
      return KernelTexts.get('browserNavigationGuard.denyReasonOf.result.1');
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return KernelTexts.get('browserNavigationGuard.denyReasonOf.result.2', { arg0: String(url) });
    }
    if (parsed.protocol === 'data:') {
      // data: 不产生网络请求，也不读本地文件系统。
      return undefined;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return KernelTexts.get('browserNavigationGuard.denyReasonOf.result.3', { arg0: String(parsed.protocol) });
    }
    const verdict = await EgressPolicy.checkAsync(
      url,
      this.options.ssrf === undefined ? {} : { ssrf: this.options.ssrf },
    );
    return verdict.blocked ? KernelTexts.get('browserNavigationGuard.denyReasonOf.result.4', { arg0: String(verdict.reason) }) : undefined;
  }

  /**
   * 判定一个**页面内请求**（导航之后的子资源/fetch）是否允许。
   *
   * 与 {@link denyReasonOf} 的差异只在协议面：`data:` / `blob:` / `about:` 不产生出站连接，
   * 放行；`file:` 等本地协议仍拒绝（浏览器会把本地文件渲染进截图/AX 树）；http(s) 仍走
   * 同一套 egress（字面量 + DNS 解析 + 内网/元数据判定）。
   *
   * @param rawUrl 请求地址。
   * @returns 允许时为 undefined；拒绝时给出可读原因。
   */
  public async denyReasonForRequest(rawUrl: string): Promise<string | undefined> {
    const url = rawUrl.trim();
    if (url === '') {
      return KernelTexts.get('browserNavigationGuard.denyReasonForRequest.result.1');
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return KernelTexts.get('browserNavigationGuard.denyReasonForRequest.result.2', { arg0: String(url) });
    }
    if (
      parsed.protocol === 'data:' ||
      parsed.protocol === 'blob:' ||
      parsed.protocol === 'about:'
    ) {
      return undefined;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return KernelTexts.get('browserNavigationGuard.denyReasonForRequest.result.3', { arg0: String(parsed.protocol) });
    }
    const verdict = await EgressPolicy.checkAsync(
      url,
      this.options.ssrf === undefined ? {} : { ssrf: this.options.ssrf },
    );
    return verdict.blocked ? KernelTexts.get('browserNavigationGuard.denyReasonForRequest.result.4', { arg0: String(verdict.reason) }) : undefined;
  }
}
