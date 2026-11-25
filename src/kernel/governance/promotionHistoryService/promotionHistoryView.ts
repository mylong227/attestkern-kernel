import type { PromotionHistoryRow } from "./promotionHistoryRow.ts";
import type { RollbackTarget } from "./rollbackTarget.ts";

/** 晋升史快照（治理台一次拉取的全部内容）。 */
export interface PromotionHistoryView {
  /** 逐行历史（**注册序**，与台账一致）。 */
  readonly rows: readonly PromotionHistoryRow[];
  /** 独立复核汇总：通过行数 / 总行数 / 首个失败行（可行动）。 */
  readonly summary: {
    readonly total: number;
    readonly verified: number;
    readonly firstFailureSeq?: number | undefined;
  };
  /** 可回滚到的快照锚点（时间倒序，最近的在最前）。 */
  readonly rollbackTargets: readonly RollbackTarget[];
}
