import type { ProjectInstructionsResult } from "./projectInstructionsResult.ts";

/** 缓存条目。 */
export interface CacheEntry {
  readonly result: ProjectInstructionsResult | null;
  readonly expiresAt: number;
}
