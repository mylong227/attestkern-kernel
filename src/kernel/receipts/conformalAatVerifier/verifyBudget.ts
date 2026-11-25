
/** 复核期累计预算（跨快照共享）。 */
export interface VerifyBudget {
  /** 已读入的单元数（full + 各 delta 的追加量）。 */
  units: number;
  /** 已读入的单元事件条数。 */
  unitsRecords: number;
  /** 已保留（物化）的全类单元槽位总数——防增量链的平方级放大。 */
  retained: number;
}
