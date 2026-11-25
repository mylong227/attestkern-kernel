
/**
 * 抽取候选：某个算子在文本中的位置、长度、优先级与归一化谓词。
 *
 * 为什么需要「优先级」：同一段文本可能同时含冒号与系动词（`Note: the config is at path`），
 * 取**出现位置最靠前**的算子作为主分割；位置相同时按固定优先级裁决（箭头 > 动词 > 系动词 > 冒号）。
 */
export interface TripleCandidate {
  /** 算子在文本中的起始下标。 */
  readonly operatorIndex: number;
  /** 算子长度（用于切出宾语）。 */
  readonly operatorLength: number;
  /** 同位置时的裁决优先级（越小越优先）。 */
  readonly priority: number;
  /** 归一化后的谓词。 */
  readonly predicate: string;
}
