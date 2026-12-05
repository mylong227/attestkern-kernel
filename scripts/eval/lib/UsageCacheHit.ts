import type { ModelUsage } from '../../../src/contracts/ports/model/modelUsage.ts';

/** 长任务用量的缓存命中率（缺缓存字段即未知、记 `-`；`longTasksRun` / `longTasksCompare` 共用）。 */
export class UsageCacheHit {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** @param usages 各次运行用量。 @returns 命中率文本；没有可算样本时为 `-`。 */
  public static of(usages: readonly (ModelUsage | undefined)[]): string {
    const tracked = usages.filter((usage) => usage?.cachedPromptTokens !== undefined);
    const prompt = tracked.reduce((sum, usage) => sum + (usage?.promptTokens ?? 0), 0);
    return prompt === 0 ? '-' : `${(100 * tracked.reduce((sum, usage) => sum + (usage?.cachedPromptTokens ?? 0), 0) / prompt).toFixed(1)}%`;
  }
}
