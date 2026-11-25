
/** 可回滚到的快照锚点（治理台"一键回滚"的目标）。 */
export interface RollbackTarget {
  /** 快照条目 seq。 */
  readonly seq: number;
  /** 快照时间。 */
  readonly ts: string;
  /** 快照里的技能数（展示"回滚会到什么状态"）。 */
  readonly skillCount: number;
}
