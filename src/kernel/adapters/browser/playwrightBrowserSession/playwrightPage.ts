import type { PlaywrightConsoleMessage } from "./playwrightConsoleMessage.ts";
import type { PlaywrightLocator } from "./playwrightLocator.ts";
import type { PlaywrightRequest } from "./playwrightRequest.ts";
import type { PlaywrightResponse } from "./playwrightResponse.ts";

export interface PlaywrightPage {
  goto(
    url: string,
    options: {
      waitUntil: 'domcontentloaded' | 'load';
      timeout: number;
      /** 取消信号（R4/p20-6：Playwright 动作支持 AbortSignal，取消即中止在飞动作）。 */
      signal?: AbortSignal;
    },
  ): Promise<PlaywrightResponse | null>;
  url(): string;
  title(): Promise<string>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(options: { fullPage: boolean }): Promise<Buffer>;
  locator(selector: string): PlaywrightLocator;
  getByText(text: string): PlaywrightLocator;
  keyboard: { press(key: string): Promise<void> };
  mouse: { wheel(dx: number, dy: number): Promise<void> };
  on(event: 'console', listener: (message: PlaywrightConsoleMessage) => void): void;
  on(event: 'pageerror', listener: (error: Error) => void): void;
  on(event: 'requestfailed', listener: (request: PlaywrightRequest) => void): void;
  on(event: 'response', listener: (response: PlaywrightResponse) => void): void;
}
