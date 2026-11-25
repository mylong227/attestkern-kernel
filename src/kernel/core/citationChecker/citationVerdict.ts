
/** 引用检查结果。 */
export interface CitationVerdict {
  /** 是否放行：纯问答 / 无文本 / 有引用 均为 true。 */
  readonly ok: boolean;
  /** 未通过原因（`ok === false` 时给出；文案在调用点内联）。 */
  readonly reason?: string | undefined;
}
