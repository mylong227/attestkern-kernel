
/** 本地最小结构：避免 `import type` 把 optional 依赖变成编译期硬依赖。 */
export interface PlaywrightLocator {
  first(): PlaywrightLocator;
  click(options: { timeout: number; signal?: AbortSignal }): Promise<void>;
  fill(value: string, options: { timeout: number; signal?: AbortSignal }): Promise<void>;
  waitFor(options: { state: 'visible'; timeout: number; signal?: AbortSignal }): Promise<void>;
  ariaSnapshot(): Promise<string>;
}
