import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import { CancelledError } from '../../foundation/cancelledError.ts';
import { SecretRedactor } from '../../foundation/secretRedactor.ts';

/** 任务边界只公开可行动的诊断。底层异常链与未裁剪事实不进入 JSON。 */
export class TaskError extends AttestError {
  public readonly retryable: boolean;
  public readonly nextAction: 'check_input' | 'check_configuration' | 'wait' | 'inspect_session' | 'request_permission';
  public readonly reason?: string;
  public readonly sessionId?: string;
  public readonly partial?: AgentResult;

  public constructor(cause: unknown, sessionId?: string, partial?: AgentResult) {
    const cancelled = CancelledError.is(cause);
    const code = cancelled ? ErrorCode.CANCELLED : cause instanceof AttestError ? cause.code : ErrorCode.INTERNAL_ERROR;
    const message = cancelled ? '任务已取消' : cause instanceof AttestError && !partial
      ? SecretRedactor.redactText(cause.message) : '任务未能完成，请核对会话记录';
    super(code, message, { cause });
    if (sessionId !== undefined) this.sessionId = sessionId;
    if (partial) Object.defineProperty(this, 'partial', { value: partial });
    if (cancelled) {
      this.name = 'CancelledError';
      this.reason = cause instanceof CancelledError && typeof cause.reason === 'string' ? cause.reason : 'cancelled';
    }
    this.retryable = !partial && code === ErrorCode.SESSION_BUSY;
    this.nextAction = partial ? 'inspect_session' : this.action();
  }

  private action(): TaskError['nextAction'] {
    switch (this.code) {
      case ErrorCode.SESSION_BUSY: return 'wait';
      case ErrorCode.NOT_CONFIGURED:
      case ErrorCode.CONFIG_ERROR:
      case ErrorCode.NOT_READY:
      // 已配置的模型承载不了任务所需能力（EX-01）：换模型 / 调整路由或输入，不是检查会话。
      case ErrorCode.NOT_SUPPORTED: return 'check_configuration';
      case ErrorCode.PERMISSION_DENIED: return 'request_permission';
      case ErrorCode.INVALID_ARGUMENT:
      case ErrorCode.NOT_FOUND:
      case ErrorCode.RESUME_INVALID: return 'check_input';
      default: return 'inspect_session';
    }
  }
}
