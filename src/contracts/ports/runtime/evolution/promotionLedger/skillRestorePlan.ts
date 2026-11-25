import type { Skill } from "../../../skill/skill.ts";

/** 还原计划：`rollback(seq)` 的产出（**不直接改注册表**——apply 由组合根注入的回调执行）。 */
export interface SkillRestorePlan {
  /** 被还原到的快照 seq。 */
  readonly seq: number;
  /** 目标技能表（快照的全量深副本；apply 者据此与当前表 diff：表内 replace、多出者移除）。 */
  readonly skills: readonly Skill[];
}
