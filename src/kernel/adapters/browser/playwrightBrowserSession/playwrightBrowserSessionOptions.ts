import type { SsrfOptions } from "../../../../contracts/ports/security/ssrfOptions.ts";

/** 构造选项。 */
export interface PlaywrightBrowserSessionOptions {
  /** 浏览器可执行文件；缺省用 `ChromeLocator`。 */
  readonly executablePath?: string | undefined;
  /** 是否 headless（默认 true）。 */
  readonly headless?: boolean | undefined;
  /** 动作缺省超时（毫秒；缺省取 `limits.browser.actionTimeoutMs`）。 */
  readonly actionTimeoutMs?: number | undefined;
  /** 页面加载超时（毫秒；缺省取 `limits.browser.loadTimeoutMs`）。 */
  readonly loadTimeoutMs?: number | undefined;
  /** SSRF 策略（可选，2026-11-07 审计 P0）：每次 goto 前过 egress 守卫。 */
  readonly ssrf?: SsrfOptions | undefined;
  /**
   * Chromium 渲染器沙箱开关（**缺省 true**）。
   *
   * 2026-12-12 CR5（R5/p23-3）：此前无条件 --no-sandbox，渲染器 RCE 直接落到内核用户权限。
   * 只有明确知道自己处在「无 user namespace / root 容器」的宿主才可显式关掉，并自行承担风险。
   */
  readonly chromiumSandbox?: boolean | undefined;
}
