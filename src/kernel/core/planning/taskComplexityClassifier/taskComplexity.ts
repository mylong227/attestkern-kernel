
export interface TaskComplexity {
  /** 是否判定为复杂多步任务。 */
  readonly complex: boolean;
  /** 命中的信号数（诊断用）。 */
  readonly score: number;
  /** 人类可读的判定理由。 */
  readonly reasons: readonly string[];
}
