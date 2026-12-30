import { AttestError, ErrorCode } from './attestError.ts';
import type { ModelUsage } from '../ports/model/modelUsage.ts';

/**
 * 模型调用错误（结构化，便于重试决策；#M6）。
 *
 * 从 `ports/model.ts` 迁出为独立模块（P1.3 端口纯化）：`src/contracts/ports/**` 只允许接口与纯类型，
 * 不得承载 `class` 实现。原路径 `ports/model.ts` 仍以 `export` 再导出本类，调用点零改动。
 */
export class ModelCallError extends AttestError {
  /** Known provider usage remains chargeable when a response fails. */
  public readonly usage?: ModelUsage | undefined;
  /** HTTP 状态码（网络层错误为 undefined）。 */
  public readonly status?: number | undefined;
  /** 是否可重试（429/408/5xx 通常可重试，4xx 客户端错误通常不可）。 */
  public readonly retryable: boolean;
  public readonly attemptsExhausted: boolean;
  public readonly attempts?: number | undefined;
  /** 服务端建议的等待毫秒数（Retry-After 头解析结果）。 */
  public readonly retryAfterMs?: number | undefined;
  /**
   * 非 2xx 响应体摘要（2026-10-20，LR-03）：仅用于错误分类（prompt_too_long/context_length），
   * 不用于展示给最终用户；调用方须按需截断/脱敏。
   */
  public readonly responseBody?: string | undefined;

  /**
   * @param message 错误信息（透传给 `AttestError`）。
   * @param opts 结构化元数据：HTTP 状态码、是否可重试、建议等待毫秒数、响应体摘要。
   */
  public constructor(
    message: string,
    opts: {
      readonly cause?: unknown;
      readonly status?: number;
      readonly retryable: boolean;
      readonly attemptsExhausted?: boolean;
      readonly attempts?: number | undefined;
      readonly retryAfterMs?: number | undefined;
      readonly responseBody?: string | undefined;
      readonly usage?: ModelUsage | undefined;
    },
  ) {
    super(ErrorCode.MODEL_CALL_ERROR, message, opts);
    this.status = opts.status;
    this.retryable = opts.retryable;
    this.attemptsExhausted = opts.attemptsExhausted ?? false;
    this.attempts = opts.attempts;
    this.retryAfterMs = opts.retryAfterMs;
    this.responseBody = opts.responseBody;
    this.usage = opts.usage;
  }

  /** 已向外投递不可撤回的增量后，所有上层都必须停止重试。 */
  public withoutRetry(): ModelCallError {
    if (!this.retryable) return this;
    return this.copy(false, this.usage, this.attempts);
  }

  private copy(retryable: boolean, usage: ModelUsage | undefined, attempts: number | undefined): ModelCallError {
    return new ModelCallError(this.message, {
      ...(this.status === undefined ? {} : { status: this.status }), retryable,
      attemptsExhausted: this.attemptsExhausted, attempts,
      retryAfterMs: this.retryAfterMs, responseBody: this.responseBody, usage, cause: this.cause,
    });
  }

  /** Retain request metadata when late usage completes an already failed response. */
  public static withUsage(error: ModelCallError, usage: ModelUsage | undefined, attempts: number | undefined = error.attempts): ModelCallError {
    if (usage === undefined && attempts === error.attempts) return error;
    return error.copy(error.retryable, usage, attempts);
  }
}
