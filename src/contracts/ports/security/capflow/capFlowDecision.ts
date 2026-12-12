import type { CapFlowBlockedDecision } from "./capFlowDecision/capFlowBlockedDecision.ts";
import type { CapFlowConfirmDecision } from "./capFlowDecision/capFlowConfirmDecision.ts";
import type { CapFlowAllowDecision } from "./capFlowDecision/capFlowAllowDecision.ts";
export type { CapFlowDecisionBase } from "./capFlowDecision/capFlowDecisionBase.ts";
export type { CapFlowBlockedDecision } from "./capFlowDecision/capFlowBlockedDecision.ts";
export type { CapFlowConfirmDecision } from "./capFlowDecision/capFlowConfirmDecision.ts";
export type { CapFlowAllowDecision } from "./capFlowDecision/capFlowAllowDecision.ts";

/**
 * 一次评估的结论（机读；R4/p02-3 起为**判别式联合**）。
 *
 * ## 为什么必须是判别式联合
 * 旧契约是一个 `blocked: boolean` + `requireApproval?: boolean` 的宽接口，于是
 * `{ blocked: true, requireApproval: true, ruleId }` 在类型层合法。执行器先判确认门后判
 * `blocked`，这种形状就被执行成「enforce 拒绝 → 审批弹框 → 审批者 allow 即执行」：
 * **deny 被降级成人审可放行**。`CapFlowPort` 是公开契约（第三方可实现），类型层不能只靠
 * 注释「两者互斥」来兜。
 *
 * 现在 `blocked: true` 的分支**不含** `requireApproval`（其类型为 `undefined`），
 * `requireApproval: true` 只出现在 `blocked: false` 的确认门分支；执行器另**先判 blocked**
 * （`StepToolCapflow`），对手写 JS 实现返回的双真形状也保持「拒绝优先」。
 */
export type CapFlowDecision =
  | CapFlowBlockedDecision
  | CapFlowConfirmDecision
  | CapFlowAllowDecision;
