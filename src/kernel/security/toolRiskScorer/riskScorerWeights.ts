import type { ToolIntentKind, ToolIntentRisk } from "../../../contracts/ports/security/toolIntent.ts";

/** 出厂权重（defaults/kernel/riskScorer.json 的形状）。 */
export interface RiskScorerWeights {
  readonly base: number;
  readonly kindWeights: Readonly<Record<ToolIntentKind, number>>;
  readonly riskAdder: Readonly<Record<ToolIntentRisk, number>>;
  readonly mutating: number;
  readonly argsBreadth: number;
  readonly argsBreadthMaxKeys: number;
}
