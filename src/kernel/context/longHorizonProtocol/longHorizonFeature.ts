
/** 功能清单里的一项。 */
export interface LongHorizonFeature {
  /** 稳定 id（`F1`、`F2`…；模型用 `markFeature` 勾选）。 */
  readonly id: string;
  /** 人类可读的功能描述（也用于 primer 的「下一步」）。 */
  readonly description: string;
  /** 是否已完成并通过验证。 */
  readonly passes: boolean;
}
