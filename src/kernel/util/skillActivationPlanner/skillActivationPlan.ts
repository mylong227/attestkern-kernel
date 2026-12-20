import type { SkillActivationCandidate } from "./skillActivationCandidate.ts";
import type { SkillConflict } from "./skillConflict.ts";

/** 规划结果。 */
export interface SkillActivationPlan {
  readonly kept: readonly SkillActivationCandidate[];
  readonly dropped: readonly SkillActivationCandidate[];
  readonly conflicts: readonly SkillConflict[];
  /** 去重/预算命中次数（观测用）。 */
  readonly duplicates: number;
}
