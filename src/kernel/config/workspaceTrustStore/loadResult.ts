import type { TrustEntry } from "./trustEntry.ts";

/** 读取结果：条目表 + 告警（损坏时为空表）。 */
export interface LoadResult {
  readonly workspaces: Record<string, TrustEntry>;
  readonly warnings: readonly string[];
}
