
/** 维护巡检与保留策略（`limits.maintenance`）。 */
export interface MaintenanceLimits {
  /** 会话保留：永远保留最新的 N 组（配置段最低 1）。 */
  readonly keepNewest: number;
  /** 会话保留：超过该天数可删。 */
  readonly maxAgeDays: number;
  /** 会话存档总量上限（字节，超出按最旧淘汰）。 */
  readonly maxBytes: number;
  /** 临时目录清扫年龄阈值（毫秒）。 */
  readonly tmpOlderThanMs: number;
  /** serve 周期巡检间隔（小时）。 */
  readonly intervalHours: number;
}
