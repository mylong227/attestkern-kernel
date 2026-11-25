
/** 确定性无损收缩度量（仅统计可收缩角色：user / assistant / tool）。 */
export interface ShrinkReport {
  /** 收缩前字节数（UTF-8）。 */
  readonly beforeBytes: number;
  /** 收缩后字节数（UTF-8）。 */
  readonly afterBytes: number;
  /** 节省字节数（≥ 0）。 */
  readonly savedBytes: number;
  /** 收缩后 / 收缩前 ∈ (0,1]，越小越省；无可收缩内容时为 1。 */
  readonly ratio: number;
}
