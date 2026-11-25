
/** 短路计数（观测面：省下多少次全量验证）。 */
export interface CascadeStats {
  /** 经过静态预检的候选数（含短路与被放行者）。 */
  readonly checked: number;
  /** 被静态预检短路（未付全量验证成本）的候选数。 */
  readonly shortCircuited: number;
  /** 按规则名的短路次数（频次可辨，供调规则）。 */
  readonly byRule: Readonly<Record<string, number>>;
}
