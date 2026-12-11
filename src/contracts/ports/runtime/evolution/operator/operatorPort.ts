import type { Candidate } from "../candidate.ts";
import type { EvolutionContext } from './evolutionContext.ts';

/** 算子端口：给定上下文产出候选（有界、确定性、带 lineage）。 */
export interface OperatorPort {
  /**
   * 产出一批候选。
   * @param ctx 调度上下文（工况桶键 + 预算）
   * @returns 候选列表（空数组 = 本轮无产出/预算耗尽；顺序须确定性）
   */
  propose(ctx: EvolutionContext): readonly Candidate[];
}
