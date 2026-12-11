import type { Skill } from '../../../contracts/ports/skill/skill.ts';

/** 稀疏化结果（审计/回归对照用）。 */
export interface SparseResult {
  /** 保留的技能（按得分降序）。 */
  readonly kept: readonly Skill[];
  /** 被剪掉的技能（长尾）。 */
  readonly dropped: readonly Skill[];
  /** 每条技能的得分（kept ∪ dropped 与输入一一对应，键 = 技能名）。 */
  readonly scores: ReadonlyMap<string, number>;
}
