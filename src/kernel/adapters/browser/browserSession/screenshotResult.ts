
/** 截图结果。 */
export interface ScreenshotResult {
  /** PNG 字节。 */
  readonly png: Buffer;
  /** 实际宽度（从 PNG 头读出，保证「说的是真值」）。 */
  readonly width: number;
  /** 实际高度（从 PNG 头读出）。 */
  readonly height: number;
  /** 导航结束后的最终地址（可能因重定向而不同于请求地址）。 */
  readonly finalUrl: string;
  /** 页面标题（取不到为空串）。 */
  readonly title: string;
}
