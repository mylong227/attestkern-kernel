import type { ApprovalDecision } from './approvalDecision.ts';
import type { ApprovalRequest } from './approvalRequest.ts';

/** 审批端口：人工/策略/LLM 审查的统一插口（fail-closed 由调用方保证）。 */
export interface ApprovalPort {
  readonly name: string;
  decide(request: ApprovalRequest): Promise<ApprovalDecision>;
  /**
   * 撤销一次仍在等待的裁决（可选）。
   *
   * 调用方超时放弃等待后调用：实现方应保证**迟到裁决不被缓存/不被复用**。
   * 不实现即视为「无缓存语义」，行为不变。
   * @param request 已放弃等待的审批请求。
   */
  discard?(request: ApprovalRequest): void;
}
