import type { SsrfOptions } from "../../../../contracts/ports/security/ssrfOptions.ts";
import { CdpClient } from "../cdpClient.ts";
import type { ChromeLocatorOptions, ChromeLookup } from "../chromeLocator.ts";
import type { ChromeProcessOptions } from "../chromeProcess.ts";
import type { ChromeProcessLike } from "./chromeProcessLike.ts";

/** 会话选项。 */
export interface BrowserSessionOptions {
  /** 显式指定的浏览器可执行文件（最高优先级）。 */
  readonly chromePath?: string | undefined;
  /** 用户数据目录（缺省自建临时目录，`close()` 时删除）。 */
  readonly userDataDir?: string | undefined;
  /** 单条 CDP 命令超时毫秒数。 */
  readonly timeoutMs?: number | undefined;
  /** 浏览器启动（等 DevTools 端点）超时毫秒数。 */
  readonly launchTimeoutMs?: number | undefined;
  /** 等待页面加载事件的超时毫秒数（默认 30s）。 */
  readonly loadTimeoutMs?: number | undefined;
  /** 浏览器定位选项（透传给定位函数）。 */
  readonly locator?: ChromeLocatorOptions | undefined;
  /**
   * 浏览器定位函数（默认 {@link ChromeLocator.locate}）。
   * 注入后即可在**不装浏览器**的机器上测「找不到浏览器」这条失败路径。
   */
  readonly locate?: ((options: ChromeLocatorOptions) => ChromeLookup) | undefined;
  /** 浏览器进程工厂（默认 `new ChromeProcess(...)`）；测试可注入假实现（不真起浏览器）。 */
  readonly createProcess?: ((options: ChromeProcessOptions) => ChromeProcessLike) | undefined;
  /**
   * CDP 连接函数（默认新建 {@link CdpClient} 并 `connect`）。
   * 测试可注入**假 CDP 连接**，从而在不依赖真 Chrome 的前提下走通整条截图链路。
   */
  readonly connectCdp?: ((url: string) => Promise<CdpClient>) | undefined;
  /**
   * SSRF 策略（可选，2026-11-07 审计 P0）：每次导航前过 egress 守卫；缺省按 env + 内置默认档。
   */
  readonly ssrf?: SsrfOptions | undefined;
}
