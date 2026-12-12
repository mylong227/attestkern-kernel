
/** 晋升记录（`append` 的输入；链字段由台账自持）。 */
export interface PromotionRecord {
  /** 被晋升的技能名。 */
  readonly name: string;
  /** 晋升来源（候选 `source`，如 `twist:a+b`；治理变更写 `governance:<state>`）。 */
  readonly source: string;
  /** ISO 时间戳（可选，缺省由台账生成）。 */
  readonly ts?: string | undefined;
  /**
   * 条目动作（缺省 `promote`，Wave A 口径逐字不变）。
   *
   * 加这个字段而**不改链的规范化形状**：动作本就参与哈希（`canonicalOf` 的 `action`），
   * 故新动作不需要新字段，既有链的哈希空间**逐字节不变**（老文件仍可验签）。
   *
   * `pack-uninstall` = 资产包入账失败后的**补偿动作**（与 `pack-install` 成对）：
   * 只撤「册」不撤「账」会让链上留下永不消失的幽灵安装记录（账实不符）。
   */
  readonly action?: 'promote' | 'governance' | 'pack-install' | 'pack-uninstall' | undefined;
}
