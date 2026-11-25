import type { InterjectionReason } from "./interjectionReason.ts";

/** 一次插话判定结果。 */
export interface InterjectionDecision {
  /** 是否与当前任务相关（true=并入当前任务；false=中断并开启新任务）。 */
  readonly related: boolean;
  /** 判定依据。 */
  readonly reason: InterjectionReason;
  /** 词面重合度（0–1；无重合为 0，仅用于观测与解释）。 */
  readonly score: number;
}
