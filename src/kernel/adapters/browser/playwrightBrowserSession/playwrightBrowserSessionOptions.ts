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
}
