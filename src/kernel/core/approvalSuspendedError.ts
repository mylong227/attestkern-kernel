import type { PendingRequest } from '../../contracts/ports/runtime/agent.ts';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';

/**
 * 审批挂起异常（R1 一等 interrupt/resume）。
 *
 * 挂起模式下（`ToolGateOptions.suspendOnNoResponse: true`）审批等待超时不再落
 * fail-closed 拒绝，而是抛出本异常：`TurnRunner` 捕获后把回合以
 * `outcome:'interrupted'` 收尾并登记 {@link PendingRequest}，宿主可跨进程恢复注入。
 *
 * 语义对齐 `CancelledError`：`TurnRunner` / `StepToolExecutor` 的 catch 侧按
 * **原样上抛**处理（不得收敛成 policy-denial——那会把「等待裁决」伪装成「工具出错」）。
 * 识别用 `ApprovalSuspendedError.is`（name 判定，跨 realm 安全），不用 instanceof 独判。
 */
export class ApprovalSuspendedError extends OmniError {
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

  /**
   * 是否为审批挂起异常（跨包/跨 realm 安全：instanceof + name 双判）。
   * @param error 捕获的异常（任意值安全）。
   * @returns 挂起异常为 true。
   */
  public static is(error: unknown): boolean {
    if (error instanceof ApprovalSuspendedError) return true;
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { name?: unknown }).name === 'ApprovalSuspendedError'
    );
  }
}
