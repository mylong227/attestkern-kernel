/**
 * 任务预算策略（R11/B1，2026-11-15；R22 自 src/kernel/eval 外迁）。
 *
 * 口径：**任务预算 = 成功运行的 p95 token × 1.2，向上取整到 10,000，下限 30,000**。
 *
 * 为什么是 p95 而不是均值：预算要覆盖「大多数成功运行」，均值会被个别短运行拉低；
 * p95 用 nearest-rank（小样本也确定），样本为空时返回 undefined，调用方必须显式处理
 * 「没测过」而不是拿一个默认值冒充测量结果。
 *
 * 为什么在 scripts 侧（R22 分类处理）：零 import 的独立执行件，唯一消费方是
 * `scripts/eval/longTasksRun.ts` 与专属测试——不进内核运行时，也不进 dist 编译单元。
 */
export class BudgetPolicy {
  /** 安全系数（p95 之上留 20% 余量）。 */
  static MULTIPLIER = 1.2;
  /** 取整粒度（10K）。 */
  static STEP = 10_000;
  /** 预算下限（低于此值的任务预算没有工程意义）。 */
  static FLOOR = 30_000;

  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('BudgetPolicy 是纯静态类，禁止实例化');
  }

  /**
   * 由成功运行的 token 样本给出预算建议。
   * @param {readonly number[]} samples 每次**成功**运行的 token 用量（非有限/非正数被忽略）。
   * @returns {{ p95: number, budget: number, samples: number } | undefined} p95 与建议预算；无有效样本时为 undefined。
   */
  static recommend(samples: readonly number[]): { p95: number; budget: number; samples: number } | undefined {
    const clean = samples
      .filter((value: number) => Number.isFinite(value) && value > 0)
      .sort((left: number, right: number) => left - right);
    if (clean.length === 0) return undefined;
    // nearest-rank p95：rank = ceil(0.95 * n)，取第 rank 个（1 基）。
    const rank = Math.max(1, Math.ceil(0.95 * clean.length));
    const p95 = clean[Math.min(clean.length - 1, rank - 1)];
    if (p95 === undefined) return undefined;
    const budget = Math.max(
      BudgetPolicy.FLOOR,
      Math.ceil((p95 * BudgetPolicy.MULTIPLIER) / BudgetPolicy.STEP) * BudgetPolicy.STEP,
    );
    return { p95, budget, samples: clean.length };
  }
}
