import type { Skill } from '../../../contracts/ports/skill/skill.ts';

/** 规划输入。 */
export interface SkillActivationCandidate {
  readonly skill: Skill;
  /** 已渲染的注入文本。 */
  readonly rendered: string;
  /** 上游相关性分（用于预算取舍与稳定排序）。 */
  readonly relevance: number;
}
