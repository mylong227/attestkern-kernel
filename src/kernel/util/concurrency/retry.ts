
import type { RetryOptions } from "./retry/retryOptions.ts";
export type { BackoffParams } from "./retry/backoffParams.ts";
export type { RetryOptions } from "./retry/retryOptions.ts";

import type { BackoffParams } from "./retry/backoffParams.ts";

/**
 * 实例持有等待器和随机源，公开静态入口使用默认实例。
 */
export class Retry {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  public constructor(
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
    random: () => number = Math.random,
  ) {
    this.sleep = sleep;
    this.random = random;
  }

  /**
   * 使用默认等待器，即使零延迟也让出当前任务。
   * @param ms 等待毫秒数。
   * @returns 等待完成的 Promise。
   */
  public static defaultSleep(ms: number): Promise<void> {
    return defaultRetry.sleep(ms);
  }

  /**
   * 计算第 n 次失败后的退避（指数 + 全抖动），封顶 maxDelayMs。
   * @param attempt 第几次尝试（1-based）。
   * @param opts 退避参数（baseDelayMs / maxDelayMs / factor）。
   * @returns 本次退避毫秒数。
   */
  public static backoffMs(attempt: number, opts: BackoffParams): number {
    return defaultRetry.backoffMs(attempt, opts);
  }

  public backoffMs(attempt: number, opts: BackoffParams): number {
    const raw = opts.baseDelayMs * Math.pow(opts.factor, attempt - 1);
    const capped = Math.min(raw, opts.maxDelayMs);
    // 全抖动：[0, capped] 均匀随机，避免重试风暴共振。
    return this.random() * capped;
  }

  /**
   * 对 `fn` 施加重试。所有尝试失败则抛出最后一次错误。
   * fail-closed：非可重试错误立即抛出，不浪费重试预算。
   * @param fn 待执行的异步操作。
   * @param options 重试选项（次数 / 退避 / 可重试判定 / 等待钩子）。
   * @returns `fn` 首次成功时的返回值。
   */
  public static withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
    return defaultRetry.withRetry(fn, options);
  }

  public async withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
    const opts = {
      maxAttempts: options.maxAttempts ?? 3,
      baseDelayMs: options.baseDelayMs ?? 200,
      maxDelayMs: options.maxDelayMs ?? 5000,
      factor: options.factor ?? 2,
    };
    // 2026-11-12 审计 P1（M53）：入参 fail-closed 校验（与 ConcurrencyLimiter 同一纪律）——
    // `maxAttempts: 0`/NaN 会让循环体从不执行，最后 `throw lastError` 抛 **undefined**：
    // 操作被跳过、调用方拿到既非结果也非错误的东西。NaN<=N 恒 false 是同族形态。
    if (
      !Number.isInteger(opts.maxAttempts) ||
      opts.maxAttempts < 1 ||
      !Number.isFinite(opts.baseDelayMs) ||
      opts.baseDelayMs < 0 ||
      !Number.isFinite(opts.maxDelayMs) ||
      opts.maxDelayMs < opts.baseDelayMs ||
      !Number.isFinite(opts.factor) ||
      opts.factor < 1
    ) {
      throw new RangeError(
        `Retry.withRetry options invalid: maxAttempts=${String(opts.maxAttempts)} (integer >= 1), baseDelayMs=${String(opts.baseDelayMs)} (>= 0), maxDelayMs=${String(opts.maxDelayMs)} (>= base), factor=${String(opts.factor)} (>= 1)`,
      );
    }
    const isRetryable = options.isRetryable ?? (() => true);
    const sleep = options.sleep ?? this.sleep;

    let lastError: unknown;
    for (let attempt = 1; attempt <= opts.maxAttempts; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        if (attempt >= opts.maxAttempts || !isRetryable(error)) {
          throw error;
        }
        const delay = this.backoffMs(attempt, opts);
        await sleep(delay);
      }
    }
    throw lastError;
  }
}

const defaultRetry = new Retry();
