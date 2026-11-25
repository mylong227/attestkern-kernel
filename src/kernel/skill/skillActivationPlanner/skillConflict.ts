
/** 冲突记录。 */
export interface SkillConflict {
  readonly a: string;
  readonly b: string;
  /** tag Jaccard 相似度（无 tag 为 0）。 */
  readonly overlap: number;
  /** 共享的独占资源（无则空数组）。 */
  readonly resources: readonly string[];
}
