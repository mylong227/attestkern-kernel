import type { PendingRequest } from '../ports/runtime/agent/pendingRequest.ts';
import { ErrorCode, AttestError } from './attestError.ts';

/** 阶段3步骤3.4-c3-a：契约错误族归位 contracts；零 I/O 依赖，内核与协议层共享同一错误语义。 */

/** onApprovalTimeout:suspend 的控制流异常；执行器透传，TurnRunner 记录挂起项。 */
export class ApprovalSuspendedError extends AttestError {
  /** 全部挂起项（并行批内多个调用同时挂起时 >1；TurnRunner 落 `turn_interrupted` 的数据源）。 */
  public readonly pendingRequests: readonly PendingRequest[];
  /** 首个挂起项（兼容单挂起调用点）。 */
  public readonly pendingRequest: PendingRequest;

  /**
   * @param pendingRequest 首个挂起项。
   * @param extraPendingRequests 同批其它挂起项（并行工具批内多个审批同时超时）。
   */
  public constructor(
    pendingRequest: PendingRequest,
    extraPendingRequests: readonly PendingRequest[] = [],
  ) {
    super(
      ErrorCode.TURN_SUSPENDED,
      `审批等待挂起（${pendingRequest.toolName}）：回合暂停，等待宿主注入 resume 命令`,
    );
    this.name = 'ApprovalSuspendedError';
    this.pendingRequest = pendingRequest;
    this.pendingRequests = [pendingRequest, ...extraPendingRequests];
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
