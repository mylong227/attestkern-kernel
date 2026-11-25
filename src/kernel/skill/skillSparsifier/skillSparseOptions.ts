
/** 稀疏化选项。 */
export interface SkillSparseOptions {
  /** 最多保留条数（默认 5；超出预算时按得分从低往高剪）。 */
  readonly maxSkills?: number;
  /** 强命中下限（默认 3 = 名字命中级）：得分 ≥ 此值的技能即使超出 top-k 也保留（fail-soft 下限）。 */
  readonly minKeepScore?: number;
}
