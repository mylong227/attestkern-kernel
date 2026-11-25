
/** Playwright route 的最小面（真实类型来自 playwright-core，这里只声明确实用到的方法）。 */
export interface PlaywrightRouteLike {
  request(): { url(): string };
  continue(): Promise<void>;
  abort(errorCode?: string): Promise<void>;
}
