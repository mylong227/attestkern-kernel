import type { Skill } from "../../../skill/skill.ts";
import type { PromotionLedgerAction } from './promotionLedgerAction.ts';

/**
 * 晋升台账条目（哈希链一环）。
 *
 * 链算法与遥测/审计链同源（`receipts/hashChain`：`hash_n = SHA256(prev_n ‖ sep ‖ canonical_n)`），
 * 但**语义独立**：台账记的是「技能表状态变化」的操作史（快照/晋升/回滚），
 * 不是「人/系统动作」的证据链——两者混用会让追责与还原互相污染（ADR-0008）。
 */
export interface PromotionLedgerEntry {
  /** 链序号（从 1 递增）。 */
  readonly seq: number;
  /** ISO 时间戳。 */
  readonly ts: string;
  /** 条目动作。 */
  readonly action: PromotionLedgerAction;
  /** snapshot：快照时的**全量**技能表；rollback：还原目标表；promote：空。 */
  readonly skills?: readonly Skill[] | undefined;
  /** promote：被晋升的技能名与来源。 */
  readonly promoted?: { readonly name: string; readonly source: string } | undefined;
  /** rollback：被还原到的快照 seq。 */
  readonly rollbackTo?: number | undefined;
  /** 上一条哈希（首条为 GENESIS 全零）。 */
  readonly prev: string;
  /** 本条哈希。 */
  readonly hash: string;
}
