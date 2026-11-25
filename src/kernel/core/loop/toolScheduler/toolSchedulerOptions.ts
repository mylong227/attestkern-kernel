
export interface ToolSchedulerOptions {
  /** 并行批最大并发，默认 8。 */
  readonly maxParallel?: number;
  /**
   * 工具是否可并行（并行安全 = 只读或无共享可变状态）。
   * 缺省用保守内置策略：write/apply/mutate 前缀视为串行，其余并行。
   */
  readonly parallelCapable?: (toolName: string) => boolean;
}
