import type { LongTaskSelfCheckItem } from "./longTaskSelfCheckItem.ts";

/** 自检报告。 */
export interface LongTaskSelfCheckReport {
  /** 全部通过为 true。 */
  readonly ok: boolean;
  /** 通过任务数。 */
  readonly passed: number;
  /** 失败任务数。 */
  readonly failed: number;
  /** 逐任务结果。 */
  readonly items: readonly LongTaskSelfCheckItem[];
}
