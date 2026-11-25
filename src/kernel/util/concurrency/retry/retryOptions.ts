
/**
 * 通用重试原语（无第三方依赖）。
 *
 * 提供指数退避 + 全抖动 + 可重试判定的 `withRetry`，供所有出网/易失败操作复用
 * （模型请求、provider 探针、外部 HTTP），避免各模块重复发明重试逻辑。
 */

/** 重试选项。 */
export interface RetryOptions {
  /** 最大尝试次数（含首次），默认 3。 */
  readonly maxAttempts?: number;
  /** 基础退避毫秒，默认 200。 */
  readonly baseDelayMs?: number;
  /** 最大退避毫秒，默认 5000。 */
  readonly maxDelayMs?: number;
  /** 退避因子，默认 2（指数）。 */
  readonly factor?: number;
  /** 可重试判定：返回 true 才重试；缺省对所有错误重试（最后一次仍失败则抛出）。 */
  readonly isRetryable?: (error: unknown) => boolean;
  /** 每次尝试前的等待钩子（注入测试时钟）。 */
  readonly sleep?: (ms: number) => Promise<void>;
}
