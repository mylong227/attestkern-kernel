import type { CapFlowDecisionBase } from "./capFlowDecisionBase.ts";

/** 放行分支（未命中 / shadow 留证 / off）。 */
export interface CapFlowAllowDecision extends CapFlowDecisionBase {
  /** false = 放行（`ruleId` 可能仍带 shadow 留证锚）。 */
  readonly blocked: false;
  /** 放行分支可显式声明不需要确认（缺省即不需要）。 */
  readonly requireApproval?: false | undefined;
}
