
/** 单 case 结果。 */
export interface LongMemEvalCaseResult {
  /** 用例 id。 */
  readonly id: string;
  /** 是否 top-k 命中答案。 */
  readonly hit: boolean;
  /** 首次命中的 rank（1-based；未命中为 null）。 */
  readonly rank: number | null;
  /** 实际召回的文本。 */
  readonly retrieved: readonly string[];
}
