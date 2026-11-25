
/** 解析结论（StepContextBuilder / Agent 消费的运行时形状；阶梯两级全 false + 无门限 = 当前行为快照）。 */
export interface ResolvedContextPolicy {
  readonly degradeLadder: { readonly shapersAggressive: boolean; readonly compactionForce: boolean };
  /** 缓存守卫：命中率门限（0,1 开区间；undefined = off）。 */
  readonly cacheGuard: { readonly hitRateFloor: number | undefined };
}
