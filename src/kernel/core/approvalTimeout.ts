import type { PendingRequestKind } from '../../contracts/ports/runtime/agent/pendingRequestKind.ts';
import type { ApprovalRequest } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import { PendingRequestFactory } from './pendingRequestFactory.ts';
import { ApprovalSuspendedError } from '../../contracts/errors/approvalSuspendedError.ts';

/** 外部裁决的单一超时实现；定时回调异常转换为 Promise 拒绝。 */
export class ApprovalTimeout {
  /** 缺省等待上限：5 分钟（人机交互的合理上界）。 */
  public static readonly DEFAULT_MS = 300_000;

  /** 构造已选定的挂起信号；启用策略由请求开场捕获。 */
  public static suspend(request: ApprovalRequest, kind: PendingRequestKind): void {
    throw new ApprovalSuspendedError(PendingRequestFactory.approval({
      requestId: request.callId ?? request.target, toolName: request.toolName,
      target: request.target, args: request.args, kind,
    }));
  }

  /** 有界等待，超时回退或执行挂起分支。@returns 审批结论；挂起时拒绝 Promise。 */
  public static async decision<T>(pending: Promise<T>, timeout: number | { readonly ms: number; readonly onTimeout: () => T }, fallback: T): Promise<T> {
    const { ms: timeoutMs, onTimeout } = typeof timeout === 'number' ? { ms: timeout, onTimeout: undefined } : timeout;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return pending;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<T>((resolve, reject) => {
          timer = setTimeout(() => {
            try { resolve(onTimeout === undefined ? fallback : onTimeout()); }
            catch (error) { reject(error); }
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
