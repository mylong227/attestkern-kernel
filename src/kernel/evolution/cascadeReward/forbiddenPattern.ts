
/** 一条禁用模式（红线）：`name` 进 reason 明细，`pattern` 为纯正则。 */
export interface ForbiddenPattern {
  /** 规则名（进 `static-fail:forbidden:<name>`，观测可辨）。 */
  readonly name: string;
  /** 命中即否决的模式。 */
  readonly pattern: RegExp;
}
