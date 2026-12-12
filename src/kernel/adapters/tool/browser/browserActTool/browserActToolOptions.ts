import type { BrowserLimits } from '../../../../../contracts/ports/config/runtimeLimits/browserLimits.ts';
import type { SsrfOptions } from "../../../../../contracts/ports/security/ssrfOptions.ts";
import type { BrowserActionPort } from '../../../../../contracts/ports/tool/browserAction/browserActionPort.ts';
import { BrowserSession } from "../../../browser/browserSession.ts";

/** 动作工具选项。 */
export interface BrowserActToolOptions {
  /** 注入执行体（测试用假实现；缺省懒建真实浏览器会话，默认 Playwright、回退 CDP）。 */
  readonly session?: BrowserActionPort | undefined;
  /** 空闲关闭毫秒数（缺省取 `limits.browser.idleCloseMs`，出厂 180s；每次动作后重置）。 */
  readonly idleCloseMs?: number | undefined;
  /** 浏览器限额（`limits.browser`；缺省取数据默认值）。 */
  readonly limits?: BrowserLimits | undefined;
  /** Playwright 浏览器可执行文件（缺省用 ChromeLocator；测试/自定义安装可用）。 */
  readonly browserExecutablePath?: string | undefined;
  /** Playwright 执行体工厂（测试注入；缺省懒建真实会话）。 */
  readonly playwrightFactory?: (() => BrowserActionPort & { close(): Promise<void> }) | undefined;
  /** CDP 回退执行体工厂（测试注入；缺省懒建 BrowserSession）。 */
  readonly cdpFactory?: (() => BrowserSession) | undefined;
  /**
   * SSRF 策略（可选，2026-11-07 审计 P0）：透传给两种引擎的导航守卫；缺省按 env + 内置默认档。
   */
  readonly ssrf?: SsrfOptions | undefined;
  /** Chromium 渲染器沙箱（缺省 true；仅无 user namespace 的宿主可显式关掉）。 */
  readonly chromiumSandbox?: boolean | undefined;
}
