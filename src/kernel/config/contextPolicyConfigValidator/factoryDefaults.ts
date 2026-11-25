
/** 出厂缺省（defaults/kernel/context-policy.json 的形状）。 */
export interface FactoryDefaults {
  readonly degradeLadder: { readonly shapersAggressive: boolean; readonly compactionForce: boolean };
}
