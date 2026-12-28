import type { ZodType } from 'zod';

import type { FileConfig } from '../../../contracts/ports/config/fileConfig.ts';
import { ssrfPolicyValidator } from '../ssrfPolicyValidator.ts';
import { toolSettingsSlice } from '../slices/toolSettingsSlice.ts';
import { extensionSettingsSlice } from '../slices/extensionSettingsSlice.ts';
import { contextSettingsSlice } from '../slices/contextSettingsSlice.ts';
import { accessPolicySlice } from '../slices/accessPolicySlice.ts';
import { ModelAccessProjection } from '../slices/modelAccessProjection.ts';
import { CostBudgetProjection } from '../slices/costBudgetProjection.ts';
import { costBudgetSlice } from '../slices/costBudgetSlice.ts';
import { runtimeLimits } from '../../util/api/limits.ts';
import { turnLimitsSlice } from '../slices/turnLimitsSlice.ts';
import { modelAccessSlice } from '../slices/modelAccessSlice.ts';
import { modelRoutingSlice } from '../slices/modelRoutingSlice.ts';
import { ConfigError } from '../../../contracts/errors/configError.ts';

/** 文件白名单与旧字段表的互斥检查共用切片声明的键。 */
export const SLICE_OWNED_FILE_KEYS: ReadonlySet<string> = new Set<string>([
  ...turnLimitsSlice.fileKeys,
  // 段校验器复用切片的子 schema，保持文件校验的顺序和错误路径。
  ...accessPolicySlice.fileKeys,
  ...contextSettingsSlice.fileKeys,
  ...extensionSettingsSlice.fileKeys,
  ...toolSettingsSlice.fileKeys,
  ...modelAccessSlice.fileKeys,
  ...modelRoutingSlice.fileKeys,
  ...costBudgetSlice.fileKeys,
  // 复合段由 LimitsConfigValidator 走同一切片，保留配置错误的路径提示。
  ...runtimeLimits.slice.fileKeys,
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
    // 单独调用文件枚举检查时也要拒绝非法出站策略。
    const issue = ssrfPolicyValidator.validate(cfg);
    if (issue !== undefined) throw new ConfigError(issue);
    ConfigSliceFieldGuard.parse(modelAccessSlice.schema, ModelAccessProjection.rawOf(cfg));
    ConfigSliceFieldGuard.parse(modelRoutingSlice.schema, { reasoning: cfg.reasoning });
    ConfigSliceFieldGuard.parse(costBudgetSlice.schema, CostBudgetProjection.fileInput(cfg));
    ConfigSliceFieldGuard.parse(turnLimitsSlice.schema, { maxSteps: cfg.maxSteps });
  }

  /**
   * 执行一次 schema 解析并把失败翻成 ConfigError。
   * @param schema 切片 schema（唯一规则来源）。
   * @param value 投影后的输入。
   * @throws ConfigError 校验失败。
   */
  public static parse<T>(schema: ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    if (issue === undefined) throw new ConfigError('配置切片校验失败');
    const field = issue.path.join('.') || '<root>';
    throw new ConfigError(`"${field}" ${issue.message}`);
  }
}
