import { ZodError, type ZodType } from 'zod';

import type { FileConfig } from '../configFile.ts';
import { costBudgetSchema, costBudgetSlice } from '../slices/costBudgetSlice.ts';
import { modelAccessSlice } from '../slices/modelAccessSlice.ts';
import { ConfigError } from './configError.ts';

/**
 * 已由 slice 接管的 FileConfig 键（阶段 1 步骤 6）。
 *
 * 集合由切片自身的 `fileKeys` 派生，不再手写第二份——新增切片时自动纳入。
 * 用途：旧 `ConfigFieldGuard` 的手写清单跳过这些键，避免同一字段两套规则。
 */
export const SLICE_OWNED_FILE_KEYS: ReadonlySet<string> = new Set<string>([
  ...modelAccessSlice.fileKeys,
  ...costBudgetSlice.fileKeys,
]);

/**
 * 文件层对已迁移字段的校验委托（阶段 1 步骤 6）。
 *
 * 规则（默认值、范围、跨字段）只在对应 zod schema 定义一次；本类只做两件事：
 * ① 把 FileConfig 的散点键投影成 slice 输入；② 把 `ZodError` 翻成统一 `ConfigError`，
 * 消息点名文件键，保证既有 fail-closed 文案判据不退化。
 *
 * 纯计算（无 I/O/环境/时钟），允许静态。
 */
export class ConfigSliceFieldGuard {
  private constructor() {}

  /**
   * 校验全部已迁移字段。
   * @param cfg 已归一化的文件配置。
   * @throws ConfigError 任一已迁移字段违反其 slice schema。
   */
  public static validate(cfg: FileConfig): void {
    const raw = cfg as Record<string, unknown>;
    ConfigSliceFieldGuard.check(modelAccessSlice.schema, {
      retryEnabled: raw['modelRetry'],
      maxAttempts: raw['modelRetryMaxAttempts'],
      baseDelayMs: raw['modelRetryBaseDelayMs'],
      circuitEnabled: raw['modelCircuitBreaker'],
      failureThreshold: raw['modelCircuitBreakerThreshold'],
      openMs: raw['modelCircuitBreakerOpenMs'],
    });
    ConfigSliceFieldGuard.check(costBudgetSchema, {
      costBudgetUsd: raw['costBudgetUsd'],
      turnCostEnvelopeUsd: raw['turnCostEnvelopeUsd'],
      costBudgetSoftRatio: raw['costBudgetSoftRatio'],
      costBudgetOnExceed: raw['costBudgetOnExceed'],
    });
  }

  /**
   * 执行一次 schema 解析并把失败翻成 ConfigError。
   * @param schema 切片 schema（唯一规则来源）。
   * @param value 投影后的输入。
   * @throws ConfigError 校验失败。
   */
  private static check(schema: ZodType, value: unknown): void {
    try {
      schema.parse(value);
    } catch (error) {
      if (error instanceof ZodError) {
        const issue = error.issues[0];
        if (issue !== undefined) {
          const field = issue.path.join('.') || '<root>';
          throw new ConfigError(`"${field}" ${issue.message}`);
        }
      }
      throw new ConfigError('配置切片校验失败');
    }
  }
}
