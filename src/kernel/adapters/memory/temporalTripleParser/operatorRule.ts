
/** 单个算子的识别规则：模式、同位置裁决优先级与谓词归一。 */
export interface OperatorRule {
  /** 算子模式（不得带 `g` 旗标，避免 `lastIndex` 跨次污染）。 */
  readonly pattern: RegExp;
  /** 同位置裁决优先级（越小越优先）。 */
  readonly priority: number;
  /** 由算子原文得到归一化谓词。 */
  readonly predicateOf: (raw: string) => string;
}
