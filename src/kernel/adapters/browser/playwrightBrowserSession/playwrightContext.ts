import type { PlaywrightPage } from "./playwrightPage.ts";

export interface PlaywrightContext {
  newPage(): Promise<PlaywrightPage>;
  close(): Promise<void>;
}
