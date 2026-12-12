import type { CapFlowDecisionBase } from "./capFlowDecisionBase.ts";

/**
 * 拦截分支（enforce 档拒绝 / shadow 档留证放行由调用方按 `blocked` 判定）。
 *
 * `requireApproval` 在本分支恒 `undefined`：拒绝不是「等人放行」。
 */
export interface CapFlowBlockedDecision extends CapFlowDecisionBase {
  /** true = 策略要求拦截（enforce 档拒绝）。 */
  readonly blocked: true;
  /** 拦截分支不携带确认门信号（类型层禁止「拒绝 + 可放行」并存）。 */
  readonly requireApproval?: undefined;
}
