
/** 一次巩固的统计（全部为边口径，不涉及事实删除）。 */
export interface TemporalConsolidationReport {
  /** 巩固前的边数。 */
  readonly before: number;
  /** 巩固后的边数（剪除模式下会变小）。 */
  readonly after: number;
  /** 被折叠的同 s+p+o 重复边数（组内非保留边；含此前已被取代关闭者，统计口径是「冗余边」）。 */
  readonly merged: number;
  /** 因 `expiresAt` 到点而关闭的边数。 */
  readonly expired: number;
  /** 已关闭/过期而被剪除的边数（`keepClosed: true` 时为 0）。 */
  readonly pruned: number;
  /** 巩固后仍可召回的活跃边数。 */
  readonly active: number;
}
