
/** 累计面（Σ 口径；每字段独立累计，只累计**有观测**的读数）。 */
export interface ToolResultBudgetReadoutTotals {
  /** Σ 外溢条数。 */
  readonly spilledResults: number;
  /** Σ 外溢节省字节。 */
  readonly spilledBytesSaved: number;
  /** Σ 构建期裁剪工具结果条数。 */
  readonly trimmedToolResults: number;
  /** Σ 构建期裁剪消息条数。 */
  readonly trimmedMessages: number;
  /** Σ 剪掉的旧工具结果条数。 */
  readonly snippedToolResults: number;
  /** Σ 构建期节省字符。 */
  readonly trimmedCharsSaved: number;
}
