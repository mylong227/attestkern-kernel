
/** 治理台要展示的一行（含**该行自己的**复核结论）。 */
export interface PromotionHistoryRow {
  /** 台账序号（治理台的行 id）。 */
  readonly seq: number;
  /** 时间戳（ISO）。 */
  readonly ts: string;
  /** 动作类型。 */
  readonly action: string;
  /** 晋升记录的资产名（非 promote 型条目为 undefined）。 */
  readonly name?: string | undefined;
  /** 溯源（如 `twist:a+b` / `pack:…`）。 */
  readonly source?: string | undefined;
  /** 回滚型条目指向的快照 seq。 */
  readonly rollbackTo?: number | undefined;
  /** 本条目的哈希。 */
  readonly hash: string;
  /** 上一条的哈希（链式连接）。 */
  readonly prev: string;
  /**
   * **本行独立复核**：自算哈希匹配 **且** `prev` 接上上一条 **且** `seq === 行号`
   * （与 `HashChainPromotionLedger.checkEntry` 同口径的序号连续性——`seq` 不在哈希正文里，
   * 只比 prev/hash 会漏掉「改号」）。
   */
  readonly verified: boolean;
  /** 复核失败原因（`verified:true` 时为 undefined）。 */
  readonly reason?: string | undefined;
}
