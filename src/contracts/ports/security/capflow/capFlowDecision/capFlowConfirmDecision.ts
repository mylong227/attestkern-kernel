import type { CapFlowDecisionBase } from "./capFlowDecisionBase.ts";

/**
 * 确认门分支（M99）：命中 `require-approval` 规则且 enforce 档。
 *
 * 调用方应走审批端口（`ApprovalPort.decide`，`source: 'capflow-confirm'` 旁路缓存）取得
 * 人工/策略确认，allow 放行 / deny 拒绝。shadow 档恒不出该分支（shadow = 只观察不改行为，
 * 确认信号经 `action` 字段承载）。
 */
export interface CapFlowConfirmDecision extends CapFlowDecisionBase {
  /** 确认门不是拦截：等待裁决期间工具未被执行。 */
  readonly blocked: false;
  /** true = 需要人工/策略确认后才可执行。 */
  readonly requireApproval: true;
}
