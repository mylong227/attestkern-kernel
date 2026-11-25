import type { SsrfOptions } from "../../../../contracts/ports/security/ssrfOptions.ts";

/** 浏览器导航守卫选项。 */
export interface BrowserNavigationGuardOptions {
  /**
   * SSRF 选项（可选）：组合根从 `config.ssrfPolicy` 解析后注入；缺省走 EgressPolicy 的
   * env 判定 + 内置默认档（与 web_fetch 同一口径）。
   */
  readonly ssrf?: SsrfOptions | undefined;
}
