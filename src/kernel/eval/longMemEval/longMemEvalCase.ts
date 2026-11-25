import type { LongMemEvalFact } from "./longMemEvalFact.ts";

/** 一条评测用例。 */
export interface LongMemEvalCase {
  /** 用例 id。 */
  readonly id: string;
  /** 问题/查询。 */
  readonly question: string;
  /** 期望答案（用于命中判定，不做语义等价）。 */
  readonly answer: string;
  /** 事实池。 */
  readonly facts: readonly LongMemEvalFact[];
}
