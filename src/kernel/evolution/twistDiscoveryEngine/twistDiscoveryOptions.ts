import type { MoireOptions } from '../../../contracts/ports/skill/moireOptions.ts';
import type { Skill } from '../../../contracts/ports/skill/skill.ts';

/** TwistDiscoveryEngine 选项。 */
export interface TwistDiscoveryOptions {
  /**
   * 候选技能池（待组合的基础技能）。
   * （GEE Kernel v1 改造）支持**技能源提供者**：传函数则每轮 `nextCandidates()` 实读
   * （修「构造时快照导致运行中注册的新技能不进池」）；传数组则行为与旧快照语义逐位等价。
   */
  readonly skills: readonly Skill[] | (() => readonly Skill[]);
  /** 组合算子（通常注入 skillRegistry.composeByTwist，即燧-1）。允许第三个选项参数。 */
  readonly compose: (a: Skill, b: Skill, opts?: MoireOptions) => Skill;
  /** 硬预算：最多生成多少候选（防无限探索 / 防算力逃逸）。 */
  readonly maxCandidates: number;
  /** 组合算子用能力场边长（默认 64，须与基准一致）。 */
  readonly fieldSize?: number | undefined;
}
