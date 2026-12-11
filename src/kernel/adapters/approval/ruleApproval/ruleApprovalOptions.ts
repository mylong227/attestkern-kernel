import type { ApprovalDecision, ApprovalRequest } from "../../../../contracts/ports/runtime/approval.ts";
import type { ApprovalRule, ApprovalRuleDecision } from "../approvalRule.ts";
import { type CommandGlob } from "../commandGlob.ts";

/** 规则审批选项。 */
export interface RuleApprovalOptions {
  /** 有序规则集：全部命中规则参与决策聚合（deny 优先 → ask → allow）。 */
  readonly rules: readonly ApprovalRule[];
  /** 规则未覆盖请求时的默认决策（缺省 'deny'，fail-closed）。 */
  readonly defaultDecision?: ApprovalRuleDecision;
  /** 'ask' 命中时的回调（交互确认）；未提供则按 deny 处理。 */
  readonly askHandler?: (request: ApprovalRequest) => Promise<ApprovalDecision>;
  /** glob 匹配器（缺省用无状态单例；注入点便于测试与替换实现）。 */
  readonly glob?: CommandGlob;
}
