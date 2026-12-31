import type { ApprovalDecision } from '../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import { ApprovalTimeout } from '../core/approvalTimeout.ts';
import { log } from '../util/logger.ts';
import type { AttestTaskOptions } from './attestKernelTypes/attestTaskOptions.ts';

/** 只接受本轮明确的裁决。即使宿主抛出形似挂起信号的异常也按拒绝处理。 */
export class TaskApproval implements ApprovalPort {
  public readonly name = 'task-callback';
  public readonly permitsEverything = false;

  public constructor(private readonly decideOnce: NonNullable<AttestTaskOptions['onApproval']>) {}

  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    let decision: ApprovalDecision | 'suspend';
    try {
      const decide = this.decideOnce;
      decision = await decide(structuredClone(request));
    } catch {
      log.warn('sdk.approval.failed', { decision: 'deny' });
      return 'deny';
    }
    if (decision === 'suspend' && request.callId) ApprovalTimeout.suspend(request, 'approval');
    return decision === 'allow' ? 'allow' : 'deny';
  }
}
