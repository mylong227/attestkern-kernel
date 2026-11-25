import type { LongMemEvalCaseResult } from "./longMemEvalCaseResult.ts";

/** 汇总结果。 */
export interface LongMemEvalReport {
  /** 用例数。 */
  readonly cases: number;
  /** 命中数。 */
  readonly hits: number;
  /** recall@k。 */
  readonly recallAtK: number;
  /** 平均倒数排名（未命中按 0）。 */
  readonly mrr: number;
  /** 逐 case 明细。 */
  readonly results: readonly LongMemEvalCaseResult[];
}
