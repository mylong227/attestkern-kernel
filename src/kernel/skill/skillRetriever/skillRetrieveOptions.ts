
/** 检索选项。 */
export interface SkillRetrieveOptions {
  /** 最多返回条数（默认 5，与 `SkillSparsifier` 的预算同口径）。 */
  readonly topK?: number;
  /** 得分下限：低于此值视为不相关，直接不返回（默认 0）。 */
  readonly minScore?: number;
}
