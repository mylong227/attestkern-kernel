import { ModelPreflightError } from './modelPreflightError.ts';
import type {
ModelOutput,
ModelPort,
ModelRequest,
ModelUsage,
StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { BudgetExceededError, ModelCallError } from '../../../contracts/ports/model/model.ts';
import { CancelledError } from '../../../foundation/cancelledError.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { TokenCount } from '../../core/api/tokens.ts';
import { ModelHttpErrors } from './modelHttpErrors.ts';
import { CancelledModelCallError } from './cancelledModelCallError.ts';
import type { DelayFn } from "./retryingModel/delayFn.ts";
import type { RetryPolicy } from "./retryingModel/retryPolicy.ts";
export type { DelayFn } from "./retryingModel/delayFn.ts";
export type { RetryPolicy } from "./retryingModel/retryPolicy.ts";

/**
 * 生产默认等待实现：真实 setTimeout。
 *
 * 模块级纯箭头（无状态、不可写），测试经构造参数注入自己的 DelayFn，
 * 不通过改静态字段取得确定性——重试/退避/jitter 算法不受影响。
 */
const realDelay = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve) => {
  const finish = (): void => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', finish);
    resolve();
  };
  const timer = setTimeout(finish, ms);
  if (signal?.aborted) finish();
  else signal?.addEventListener('abort', finish, { once: true });
});

/**
 * @beta
 * 默认重试策略。
 */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 500,
  maxDelayMs: 15_000,
  jitter: 0.1,
};

/**
 * @beta
 * 模型调用重试装饰器（#M6）：可重试错误按指数退避 + 抖动重试，尊重 Retry-After；
 * 不可重试错误直接上抛。流式调用一旦已投递增量即冻结为不可重试（避免重复计费/重复文本）。
 */
export class RetryingModel implements ModelPort {
  /** 适配器名（端口契约），透传内部模型的 name，对上层完全透明。 */
  public readonly name: string;
  private readonly delay: DelayFn;
  private readonly random: () => number;

  /** 流式生成：仅当内部模型具备 stream 时才定义（避免对 mock 虚假广告）。 */
  public readonly stream?: (
    request: ModelRequest,
    callbacks: StreamCallbacks,
  ) => Promise<ModelOutput>;

  public constructor(
    /** 被装饰的底层模型端口（generate/stream 都经它执行）。 */
    private readonly inner: ModelPort,
    /** 重试策略（尝试次数、退避与抖动参数）。 */
    private readonly policy: RetryPolicy = DEFAULT_RETRY_POLICY,
    /** 等待函数（生产为真实 setTimeout，测试可注入 no-op）。 */
    timing: DelayFn | { readonly delay: DelayFn; readonly random: () => number } = realDelay,
  ) {
    this.delay = typeof timing === 'function' ? timing : timing.delay;
    this.random = typeof timing === 'function' ? Math.random : timing.random;
    this.name = inner.name;
    if (inner.stream !== undefined) {
      const innerStream = inner.stream.bind(inner);
      this.stream = (request, callbacks) => {
        // 已向调用方投递过增量 ⇒ 重放会在 UI/事件流里留下重复文本，且厂商按两次计费；
        // 这种流一旦失败就冻结为不可重试（首次请求的 usage 仍经 knownUsage 保留）。
        let delivered = false;
        const wrapped: StreamCallbacks = {
          ...callbacks,
          onText: (text) => { delivered = true; callbacks.onText(text); },
          onToolInput: (delta) => { delivered = true; callbacks.onToolInput?.(delta); },
        };
        return this.run(
          (attempt, signal) => {
            if (attempt > 1) callbacks.onReset?.(attempt);
            return innerStream(signal === undefined ? request : { ...request, signal }, wrapped);
          },
          request.signal,
          // 只有调用方**显式声明**可撤回已投递增量时才允许重放；`onReset` 仅负责撤回展示，
          // 不再作为「可再次计费」的凭证（否则生产主链路永远允许整条重放）。
          () => delivered && (callbacks.allowReplayAfterDelivery !== true || callbacks.onReset === undefined),
        );
      };
    }
  }

  /** 生成响应（带重试）。
   * @param request 模型请求（原样透传给内部模型）。
   * @returns 首次成功的输出；不可重试错误或达到最大尝试次数后上抛最后一个错误。
   */
  public generate(request: ModelRequest): Promise<ModelOutput> {
    return this.run((_attempt, signal) => this.inner.generate(signal === undefined ? request : { ...request, signal }), request.signal);
  }

  /** 执行 + 重试主循环；`delivered` 为真时冻结错误（流式已投递增量）。 */
  private async run(fn: (attempt: number, signal?: AbortSignal) => Promise<ModelOutput>, callerSignal?: AbortSignal, delivered?: () => boolean): Promise<ModelOutput> {
    const deadline = this.policy.maxElapsedMs;
    const signal = deadline !== undefined && Number.isSafeInteger(deadline) && deadline > 0
      ? AbortSignal.any([...(callerSignal === undefined ? [] : [callerSignal]), AbortSignal.timeout(deadline)]) : callerSignal;
    let attempt = 0;
    let physicalAttempts = 0;
    let lastError: unknown = new Error('unreachable');
    let knownUsage: ModelUsage | undefined;
    while (true) {
      attempt += 1;
      if (knownUsage) RetryingModel.throwIfAborted(signal, knownUsage, physicalAttempts);
      else RetryingModel.assertNotAborted(signal);
      try {
        const output = await fn(attempt, signal);
        return { ...output, ...(knownUsage === undefined ? {} : { usage: TokenCount.mergeUsage(knownUsage, output.usage) }),
          attempts: physicalAttempts + (output.attempts ?? 1) };
      } catch (err) {
        // 下一次预占在本地失败时，此前已发送的物理请求仍有费用和用量。
        if (err instanceof BudgetExceededError) {
          throw err.withUsage(TokenCount.mergeUsage(knownUsage, err.usage), physicalAttempts + err.attempts);
        }
        physicalAttempts += err instanceof ModelCallError || err instanceof ModelPreflightError ? err.attempts ?? 1 : 1;
        if (err instanceof ModelCallError) knownUsage = TokenCount.mergeUsage(knownUsage, err.usage);
        // R4/p21-2：取消路径**先合并用量再上抛**。旧实现直接 `signal.throwIfAborted()`，
        // 把已合并进 knownUsage 的用量整条丢掉——每次用户按 Stop 中断一条已吐过 usage 的
        // 流，成本账本/回合 token 预算都少记一笔（预算层只认 error.usage）。
        if (CancelledError.is(err)) {
          throw new CancelledModelCallError(ErrorMessage.of(err), knownUsage, physicalAttempts);
        }
        RetryingModel.throwIfAborted(signal, knownUsage, physicalAttempts);
        lastError = err;
        // 已投递增量：不重试（冻结为不可重试，保留 usage 供账本入账）。
        if (delivered?.() === true) {
          lastError = RetryingModel.frozen(err);
          break;
        }
        if (attempt >= this.policy.maxAttempts || !RetryingModel.isRetryable(err)) {
          break;
        }
        await this.waitBackoff(err, attempt, signal);
      }
    }
    if (lastError instanceof ModelCallError) lastError = ModelCallError.withUsage(lastError, knownUsage, physicalAttempts);
    if (lastError instanceof ModelCallError && lastError.attemptsExhausted) throw lastError;
    if (RetryingModel.isRetryable(lastError)) {
      const modelError = lastError instanceof ModelCallError ? lastError : undefined;
      throw new ModelCallError(ErrorMessage.of(lastError), {
        ...(modelError?.status !== undefined ? { status: modelError.status } : {}),
        retryable: true, attemptsExhausted: true, attempts: physicalAttempts,
        retryAfterMs: modelError?.retryAfterMs, responseBody: modelError?.responseBody,
        usage: knownUsage,
      });
    }
    throw lastError;
  }

  /** 退避等待（可取消）：等待期间信号置位即提前返回。 */
  private async waitBackoff(err: unknown, attempt: number, signal?: AbortSignal): Promise<void> {
    const ms = this.delayFor(err, attempt);
    if (this.delay === realDelay) {
      await realDelay(ms, signal);
      return;
    }
    if (signal === undefined) {
      await this.delay(ms);
      return;
    }
    // 2026-11-07 审计 P2：旧实现 `Promise.race` 之后不摘监听器——每次退避都在调用方
    // 的 AbortSignal 上留一个闭包（长会话按重试次数累积）。finally 里移除。
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      onAbort = (): void => resolve();
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([this.delay(ms), aborted]);
    } finally {
      if (onAbort !== undefined) {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  /** 信号已置位即抛 AbortError（不再发起新尝试）。 */
  private static assertNotAborted(signal?: AbortSignal): void {
    if (signal !== undefined && signal.aborted) {
      const abort = new Error(`模型调用已被取消（重试前检查到 AbortSignal 已置位）`);
      abort.name = 'AbortError';
      throw abort;
    }
  }

  /**
   * 取消路径的统一上抛（R4/p21-2）：**先保留已发生用量**，再抛取消。
   *
   * 无用量时保持改造前逐字一致的 `signal.throwIfAborted()`（取消语义不变）；
   * 有用量时上抛 {@link CancelledModelCallError}——它仍是取消（name = `CancelledError`，
   * 熔断器不计失败），但预算层能按 `usage` 入账。
   * @param signal 本次调用信号。
   * @param usage 已合并的用量（可为 undefined）。
   * @returns 无返回值。
   * @throws AbortError 或 CancelledModelCallError（信号已置位时）。
   */
  private static throwIfAborted(signal: AbortSignal | undefined, usage: ModelUsage | undefined, attempts: number): void {
    if (signal === undefined || !signal.aborted) return;
    if (usage === undefined) {
      signal.throwIfAborted();
      return;
    }
    const reason: unknown = signal.reason;
    throw new CancelledModelCallError(
      `模型调用已被取消（已发生的用量仍需入账）：${reason === undefined ? '' : ErrorMessage.of(reason)}`,
      usage, attempts,
    );
  }

  /**
   * 已投递增量后的失败冻结为不可重试（保留状态/用量/响应体）。
   * @param err 单次尝试抛出的错误。
   * @returns 不可重试的 ModelCallError。
   */
  private static frozen(err: unknown): ModelCallError {
    if (err instanceof ModelCallError) return err.withoutRetry();
    return new ModelCallError(ErrorMessage.of(err), { retryable: false, cause: err });
  }

  /** 本次等待毫秒：优先 Retry-After（独立上界，不被指数退避的 maxDelayMs 截断），否则指数退避 × 抖动。 */
  private delayFor(err: unknown, attempt: number): number {
    if (err instanceof ModelCallError && err.retryAfterMs !== undefined) {
      // Retry-After 是服务端明确要求：压到 maxDelayMs（默认 15s）会让 429 反复失败。
      return Math.min(ModelHttpErrors.MAX_RETRY_AFTER_MS, Math.max(0, err.retryAfterMs));
    }
    const exp = Math.min(this.policy.maxDelayMs, this.policy.baseDelayMs * 2 ** (attempt - 1));
    const jitter = 1 + (this.random() * 2 - 1) * this.policy.jitter;
    return Math.min(this.policy.maxDelayMs, Math.round(exp * jitter));
  }
  /**
   * @beta
   * 错误可重试性判定（#M6）：ModelCallError.retryable > 显式标记 > HTTP 状态码 > 网络码/消息。
   * @param err 待判定的错误（任意抛出值）。
   * @returns 是否值得重试。
   */
  public static isRetryable(err: unknown): boolean {
    if (err == null) return false;
    if (err instanceof ModelCallError) {
      return err.retryable && !err.attemptsExhausted;
    }
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) return false;
    const e = err as {
      readonly status?: number;
      readonly retryable?: boolean;
      readonly code?: string;
      readonly message?: string;
    };
    if (e.retryable === true) {
      return true;
    }
    if (e.retryable === false) {
      return false;
    }
    if (typeof e.status === 'number') {
      return (
        e.status === 429 ||
        e.status === 408 ||
        e.status === 409 ||
        (e.status >= 500 && e.status <= 599)
      );
    }
    const code = e.code;
    if (typeof code === 'string') {
      return [
        'ECONNRESET',
        'ETIMEDOUT',
        'ECONNREFUSED',
        'ENOTFOUND',
        'ECONNABORTED',
        'EPIPE',
        'UND_ERR_SOCKET',
        'UND_ERR_CONNECT_TIMEOUT',
        'UND_ERR_HEADERS_TIMEOUT',
        'UND_ERR_BODY_TIMEOUT',
      ].includes(code);
    }
    // 消息兜底：undici/fetch 中途断连的标准文本（terminated / socket hang up / other side closed）
    // 属瞬时网络故障，不重试会白丢整题；与 HTTP 状态码判据并列。
    const message = typeof e.message === 'string' ? e.message : '';
    return /fetch failed|network|timeout|econnreset|terminated|socket hang up|other side closed|premature close/i.test(
      message,
    );
  }
}
