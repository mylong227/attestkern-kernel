import type { PlaywrightRouteLike } from "./playwrightRouteLike.ts";

/** Playwright page 的最小面（`route` 在真实 Page 上一定存在；可选只为旧版本兜底）。 */
export interface PlaywrightRouteCapablePage {
  route?(
    url: string,
    handler: (route: PlaywrightRouteLike) => void | Promise<void>,
  ): Promise<void> | void;
}
