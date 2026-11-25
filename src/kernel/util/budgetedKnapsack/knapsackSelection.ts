
/** 选择结果。 */
export interface KnapsackSelection {
  /** 选中项在输入数组中的下标（升序）。 */
  readonly indices: readonly number[];
  /** 总价值。 */
  readonly value: number;
  /** 总重量。 */
  readonly weight: number;
}
