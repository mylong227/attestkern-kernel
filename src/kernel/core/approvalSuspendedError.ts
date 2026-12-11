import type { PendingRequest } from '../../contracts/ports/runtime/agent/pendingRequest.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** onApprovalTimeout:suspend 的控制流异常；执行器透传，TurnRunner 记录挂起项。 */
export class ApprovalSuspendedError extends AttestError {
  /** 挂起项（TurnRunner 落 `turn_interrupted` 事件与 TurnOutcome 的数据源）。 */
  public readonly pendingRequest: PendingRequest;

  public constructor(pendingRequest: PendingRequest) {
    super(
      ErrorCode.TURN_SUSPENDED,
      `审批等待挂起（${pendingRequest.toolName}）：回合暂停，等待宿主注入 resume 命令`,
    );
    this.name = 'ApprovalSuspendedError';
    this.pendingRequest = pendingRequest;
  }

  /** 跨 realm 识别挂起异常。@param error 任意异常。@returns 是否为挂起。 */
  public static is(error: unknown): boolean {
    if (error instanceof ApprovalSuspendedError) return true;
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { name?: unknown }).name === 'ApprovalSuspendedError'
    );
  }
}
