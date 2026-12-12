import type { BrowserLimits } from '../../../../../contracts/ports/config/runtimeLimits/browserLimits.ts';
import type { SsrfOptions } from "../../../../../contracts/ports/security/ssrfOptions.ts";
import type { ImageResizerPort } from "./imageResizerPort.ts";
import type { ScreenshotSessionFactory } from "./screenshotSessionFactory.ts";

/** 截图工具构造选项（2026-11-07 审计 P0：新增 ssrf 注入点）。 */
export interface BrowserScreenshotToolOptions {
  /** 会话工厂（缺省按引擎选择真实会话；测试注入假实现）。 */
  readonly factory?: ScreenshotSessionFactory | undefined;
  /** CDP 回退工厂（Playwright 主会话失败后的显式降级；缺省构造真实 CDP 会话）。 */
  readonly cdpSessionFactory?: ScreenshotSessionFactory | undefined;
  /** 图片缩放端口（缺省不缩放，交付原始 PNG）。 */
  readonly resizer?: ImageResizerPort | undefined;
  /** 浏览器限额（`limits.browser`；缺省取数据默认值）。 */
  readonly limits?: BrowserLimits | undefined;
  /** SSRF 策略（导航守卫注入点；缺省按 env + 内置默认档）。 */
  readonly ssrf?: SsrfOptions | undefined;
  /** Chromium 渲染器沙箱（缺省 true；仅无 user namespace 的宿主可显式关掉）。 */
  readonly chromiumSandbox?: boolean | undefined;
}
