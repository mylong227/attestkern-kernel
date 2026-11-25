
/** 降档阶梯配置（第 2/3 级；第 1 级恒开、不可配置——它是既有行为）。 */
export interface DegradeLadderConfig {
  /** 阶梯第 2 级：shapers 激进裁剪（旧轮剪枝）随降档启用（缺省 false）。 */
  readonly shapersAggressive?: boolean | undefined;
  /** 阶梯第 3 级：强制压缩随降档启用（缺省 false）。 */
  readonly compactionForce?: boolean | undefined;
}
