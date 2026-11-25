
/** 一条「出货默认但无价目」的登记项。 */
export interface UnpricedDefault {
  /** 命中的登记键（模型名或前缀）。 */
  readonly key: string;
  /** 为什么不登记价格（必须写清"是查不到"还是"是零成本"）。 */
  readonly reason: string;
}
