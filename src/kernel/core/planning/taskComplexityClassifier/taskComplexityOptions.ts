
/** 分类阈值。 */
export interface TaskComplexityOptions {
  /** 长文本阈值（字符数）。 */
  readonly minChars?: number;
  /** 至少命中的动作词数量。 */
  readonly minActionSignals?: number;
}
