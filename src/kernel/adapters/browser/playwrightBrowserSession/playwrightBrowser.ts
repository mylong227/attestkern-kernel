import type { PlaywrightContext } from "./playwrightContext.ts";

export interface PlaywrightBrowser {
  newContext(options: { viewport: { width: number; height: number } }): Promise<PlaywrightContext>;
  close(): Promise<void>;
}
