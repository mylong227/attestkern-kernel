import type { DecompositionStep } from "./decompositionStep.ts";

/** 待评分的计划。 */
export interface DecompositionPlan {
  /** 步骤序列（数组顺序即执行顺序）。 */
  readonly steps: readonly DecompositionStep[];
}
