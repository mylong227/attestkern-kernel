
/** 缓存守卫配置（样本源 = M64 读数台账累计面，Σ/Σ 口径与容量统计服务一致）。 */
export interface CacheGuardConfig {
  /** 命中率下限（0,1 开区间；累计命中率低于它即告警；缺省 undefined = off）。 */
  readonly hitRateFloor?: number | undefined;
}
