
/** 撕裂尾行修复报告。 */
export interface TornTailReport {
  /** 是否发现并修复了撕裂尾行。 */
  readonly repaired: boolean;
  /** 修复时丢弃的残行字节数（无撕裂为 0）。 */
  readonly bytesLost: number;
}
