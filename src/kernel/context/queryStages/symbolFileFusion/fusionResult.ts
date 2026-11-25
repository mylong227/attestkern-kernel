
/** 融合阶段产物。 */
export interface FusionResult {
  /** 扩散/基线后的符号分数（符号输出用）。 */
  readonly finalScores: Float64Array;
  /** 第一段候选文件（完整 fileScore 排序，不截断——截断由重排/FILE_K 承担）。 */
  readonly candidateFiles: readonly string[];
}
