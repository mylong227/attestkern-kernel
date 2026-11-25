
/** 挖掘出的失败签名（聚类）。 */
export interface FailureSignature {
  /** 签名键：`kind × 域`（域取 location 的首个路径段或用例前缀）。 */
  readonly key: string;
  /** 出现次数。 */
  readonly count: number;
  /** 首条与末条的位置样本。 */
  readonly samples: readonly string[];
}
