/** 新旧字段归并对：新键优先、旧键回落，两者并存取新值（不求和/不拼接）。 */
export interface AttributeCoalesceField {
  /** 新键（优先）。 */
  readonly primary: string;
  /** 废弃旧键（回落）。 */
  readonly legacy: string;
}
