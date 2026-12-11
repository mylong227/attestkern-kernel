import type { ScreenshotRequest, ScreenshotResult } from "../../../browser/browserSession.ts";

/** 会话接缝：只暴露本工具要用的两个方法，便于测试注入假实现（不真起浏览器）。 */
export interface ScreenshotSession {
  /**
   * 打开页面并截图。
   *
   * @param request 截图请求。
   * @returns 截图结果。
   */
  screenshot(request: ScreenshotRequest): Promise<ScreenshotResult>;

  /**
   * 关闭会话。
   *
   * @returns 关闭完成。
   */
  close(): Promise<void>;
}
