import type { CriterionResult } from "./criterionResult.ts";

/** 清单整体判定。 */
export interface ChecklistVerdict {
  /** 全部判据通过才为 true（fail-closed）。 */
  readonly passed: boolean;
  /** 各判据明细。 */
  readonly results: readonly CriterionResult[];
  /** 未通过判据的 id 列表（passed 时为空数组）。 */
  readonly failures: readonly string[];
}
