
/** 浏览器（CDP / Playwright）限额（`limits.browser`）。 */
export interface BrowserLimits {
  /** Playwright 动作（click/fill/wait_for 等）的缺省超时（毫秒）。 */
  readonly actionTimeoutMs: number;
  /** 页面加载等待超时（毫秒）。 */
  readonly loadTimeoutMs: number;
  /** 单条 CDP 命令超时（毫秒）。 */
  readonly commandTimeoutMs: number;
  /** CDP WebSocket 建连超时（毫秒）。 */
  readonly connectTimeoutMs: number;
  /** 等浏览器 DevTools 端点就绪的启动超时（毫秒）。 */
  readonly launchTimeoutMs: number;
  /** 浏览器可用性探测超时（毫秒）。 */
  readonly probeTimeoutMs: number;
  /** `browser_screenshot` / `browser_act` 的空闲自动关闭定时器（毫秒）。 */
  readonly idleCloseMs: number;
}
