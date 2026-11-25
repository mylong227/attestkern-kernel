import type { SkillSourceEntry } from "./skillSourceEntry.ts";

/** 一次同步的结果。 */
export interface SkillSourceSyncReport {
  /** 逐包裁决（与 `list()` 同序）。 */
  readonly entries: readonly SkillSourceEntry[];
  /** 实际进入安装路径的包名。 */
  readonly installed: readonly string[];
  /** 被拒包名（附原因在 `entries` 里）。 */
  readonly refused: readonly string[];
}
