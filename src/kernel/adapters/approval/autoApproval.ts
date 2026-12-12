import type { ApprovalDecision } from '../../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../contracts/ports/runtime/approval/approvalRequest.ts';

/** 自动放行审批适配器：默认允许一切（M0 兜底，生产请换策略/人工/LLM 审查）。 */
export class AutoApproval implements ApprovalPort {
  /**
   * 审批器标识：固定为 'auto'，用于日志/分组区分自动放行兜底实现。
   */
  public readonly name = 'auto';

  /** 行为自述：本端口对一切请求放行（组合守卫据此拒绝「放权审批 × 非隔离沙箱」）。 */
  public readonly permitsEverything = true;

  /** 全部放行。
   * @param _request 审批请求（本实现不做任何检查，忽略）。
   * @returns 恒为 'allow'。
   */
  public async decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    return 'allow';
  }
}
