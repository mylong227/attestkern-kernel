import type { ToolIntent } from "./toolIntent.ts";

/** 决策结果。 */
export interface ToolIntentDecision {
  /** 是否允许执行。 */
  readonly allow: boolean;
  /** 是否建议审批（当前 ToolGate 已有审批面；此位供上层接线）。 */
  readonly requireApproval: boolean;
  /** 拒绝/观察理由。 */
  readonly reason: string | undefined;
  /** 意图。 */
  readonly intent: ToolIntent;
}
