import type { ChromeLaunchResult } from "../chromeProcess.ts";

/**
 * 浏览器进程最小面：`ChromeProcess` 结构化满足；测试可注入假实现（不真起浏览器）。
 */
export interface ChromeProcessLike {
  /**
   * 启动浏览器并等待 DevTools 端点就绪。
   *
   * @returns 端点信息。
   */
  launch(): Promise<ChromeLaunchResult>;

  /**
   * 结束浏览器进程（幂等）。
   *
   * @returns 无返回值。
   */
  kill(): void;
}
