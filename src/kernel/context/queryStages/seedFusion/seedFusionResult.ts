
/** 种子阶段产物。 */
export interface SeedFusionResult {
  /** 三路并集的符号 id 集（图扩散/层化图会继续往里补充）。 */
  readonly symIdSet: Set<number>;
  /** 归一化加权后的种子分数（PageRank 重启向量）。 */
  readonly seed: Map<number, number>;
}
