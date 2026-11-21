/**
 * 任务预算策略类型声明（R11/B1 口径；实现见同目录 budgetPolicy.mjs）。
 */
export declare class BudgetPolicy {
  /** 安全系数（p95 之上留 20% 余量）。 */
  static readonly MULTIPLIER: number;
  /** 取整粒度（10K）。 */
  static readonly STEP: number;
  /** 预算下限。 */
  static readonly FLOOR: number;

  private constructor();

  /**
   * 由成功运行的 token 样本给出预算建议。
   * @param samples 每次**成功**运行的 token 用量（非有限/非正数被忽略）。
   * @returns p95 与建议预算；无有效样本时为 undefined。
   */
  static recommend(
    samples: readonly number[],
  ): { readonly p95: number; readonly budget: number; readonly samples: number } | undefined;
}
