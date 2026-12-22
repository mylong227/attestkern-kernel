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
  public static rawOf(
    partial: Pick<AttestConfig, (typeof modelAccessSlice.fileKeys)[number]>,
  ): Readonly<Record<string, unknown>> {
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
   * 从旧配置投影并解析出模型访问配置。
   * @param partial 旧配置（字段仍散落在 AttestConfig 上）。
   * @returns 已解析的模型访问配置（默认/校验单源）。
   */
  public static of(partial: AttestConfig): ModelAccessConfig {
    return modelAccessSlice.parse(ModelAccessProjection.rawOf(partial));
  }
}
