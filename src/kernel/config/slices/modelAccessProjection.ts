import type { AttestConfig } from '../../../contracts/ports/config/attestConfig.ts';
import type { ModelAccessConfig } from './modelAccessConfig.ts';
import { modelAccessSlice } from './modelAccessSlice.ts';

/**
 * 模型访问配置的 legacy 投影（阶段 1 过渡）：把旧 `AttestConfig` 上的散点字段
 * 映射为切片输入，再经唯一解析入口产出已解析值。
 *
 * 这是**只读投影**：默认值、类型/范围校验、跨字段约束全部归 modelAccessSlice，
 * 本类不持有第二套默认或校验；待调用方直接持有 ConfigSnapshot 后即删除。
 * 纯计算（无 I/O/环境/时钟），允许静态。
 */
export class ModelAccessProjection {
  private constructor() {}

  /**
   * 正向投影：散点字段 → 切片 raw 输入（不含默认值/校验）。
   * 供启动期 composer 组装跨模块快照，与 {@link of} 共用同一份字段映射。
   * @param partial 旧配置（字段仍散落在 AttestConfig 上）。
   * @returns 未解析的切片输入。
   */
  public static rawOf(partial: AttestConfig): Readonly<Record<string, unknown>> {
    return {
      retryEnabled: partial.modelRetry,
      maxAttempts: partial.modelRetryMaxAttempts,
      baseDelayMs: partial.modelRetryBaseDelayMs,
      circuitEnabled: partial.modelCircuitBreaker,
      failureThreshold: partial.modelCircuitBreakerThreshold,
      openMs: partial.modelCircuitBreakerOpenMs,
    };
  }

  /**
   * 反向写回：已解析切片值 → 散点字段覆盖层（阶段 1 过渡）。
   *
   * 写回的是**已解析值**（已填默认、已校验），下游装配器经 {@link of} 再读时
   * 命中同一 schema 的幂等重解析，解析结果唯一。缺省字段不写回，避免破坏
   * 「未配置 = 走默认」的既有语义（schema 默认值仍唯一来源）。
   * @param partial 原始配置（用于判断哪些字段确实需要写回）。
   * @param parsed composer 已解析的切片值。
   * @returns 仅含显式配置字段的覆盖层。
   */
  public static apply(
    partial: AttestConfig,
    parsed: ModelAccessConfig,
  ): Partial<AttestConfig> {
    return {
      ...(partial.modelRetry !== undefined ? { modelRetry: parsed.retryEnabled } : {}),
      ...(partial.modelRetryMaxAttempts !== undefined
        ? { modelRetryMaxAttempts: parsed.maxAttempts }
        : {}),
      ...(partial.modelRetryBaseDelayMs !== undefined
        ? { modelRetryBaseDelayMs: parsed.baseDelayMs }
        : {}),
      ...(partial.modelCircuitBreaker !== undefined
        ? { modelCircuitBreaker: parsed.circuitEnabled }
        : {}),
      ...(partial.modelCircuitBreakerThreshold !== undefined
        ? { modelCircuitBreakerThreshold: parsed.failureThreshold }
        : {}),
      ...(partial.modelCircuitBreakerOpenMs !== undefined
        ? { modelCircuitBreakerOpenMs: parsed.openMs }
        : {}),
    };
  }

  /**
   * 从旧配置投影并解析出模型访问配置。
   * @param partial 旧配置（字段仍散落在 AttestConfig 上）。
   * @returns 已解析的模型访问配置（默认/校验单源）。
   */
  public static of(partial: AttestConfig): ModelAccessConfig {
    return modelAccessSlice.parse(ModelAccessProjection.rawOf(partial));
  }
}
