import type { SourceCapability } from './sourceCapability.ts';
import type { CapFlowAction } from "./capFlowAction.ts";

/** 一次评估的结论（机读；拒绝时 detail 含规则 id 与来源集）。 */
export interface CapFlowDecision {
  /** true = 策略要求拦截（enforce 档拒绝；shadow 档留证放行）。 */
  readonly blocked: boolean;
  /**
   * 命中规则的动作（M99 review-r14 P1-3，两档都带——shadow 观测面据此可回答
   * 「若切 enforce 会产生多少确认弹框/拦截」，容量与疲劳度信号不再丢失）。
   */
  readonly action?: CapFlowAction | undefined;
  /**
   * true = 确认门（M99）：命中 `require-approval` 规则且 enforce 档——调用方应走
   * 审批端口（`ApprovalPort.decide`，`source: 'capflow-confirm'` 旁路缓存）取得
   * 人工/策略确认，allow 放行 / deny 拒绝；shadow 档恒不出该字段（shadow =
   * 只观察不改行为，确认信号经 `action` 字段承载）。与 `blocked` 互斥（同一次
   * 评估只会命中一条规则）。
   */
  readonly requireApproval?: boolean | undefined;
  /** 命中的规则 id（命中时必填）。 */
  readonly ruleId?: string | undefined;
  /** 命中的来源能力。 */
  readonly source?: SourceCapability | undefined;
  /** 人读细节（已脱敏）。 */
  readonly detail?: string | undefined;
}
