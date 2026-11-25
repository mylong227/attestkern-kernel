
/**
 * 工具观测压缩（P5 · SWE-agent 式 ACI）。
 *
 * 目标不是「把输出变短」这么简单，而是**在有限预览里保住可行动信息**：
 * 错误/断言/异常行优先，其次头尾；完整内容仍由外溢器落盘，可 `spill_read` 读回。
 */

/** 压缩选项。 */
export interface ObservationPreviewOptions {
  /** 最多保留行数（默认 40）。 */
  readonly maxLines?: number;
  /** 最多字符数（默认 4000）。 */
  readonly maxChars?: number;
}
