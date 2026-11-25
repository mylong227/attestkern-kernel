
/** 本地最小结构：避免 `import type` 把 optional 依赖变成编译期硬依赖。 */
export interface PlaywrightLocator {
  first(): PlaywrightLocator;
  click(options: { timeout: number }): Promise<void>;
  fill(value: string, options: { timeout: number }): Promise<void>;
  waitFor(options: { state: 'visible'; timeout: number }): Promise<void>;
  ariaSnapshot(): Promise<string>;
}
