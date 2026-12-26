
/** 压缩选项。 */
export interface CompressOptions {
  /** 单片输出超过该行数才截断。默认 200。 */
  readonly maxLines?: number;
  /** 截断时保留的头部行数。默认 40。 */
  readonly headLines?: number;
  /** 截断时保留的尾部行数。默认 40。 */
  readonly tailLines?: number;
  /** 第 N 条对话轮次之后的历史折叠为单行摘要。默认 8。 */
  readonly foldAfter?: number;
  /** 是否压缩 JSON 块（去缩进）。默认 true。 */
  readonly minifyJson?: boolean;
  /** 是否去除完全重复的分片。默认 true。 */
  readonly dedupe?: boolean;
  /**
   * 是否折叠空行与行尾空白（**默认 false，2026-11-03 盘点修复**）。
   * 该变换**有语义风险**：补丁上下文 / YAML 正文里的行尾空格与空行数是内容，
   * 在模型看到之前改写它们会让 patch 应用失配。需要极限省字节时显式开启，
   * 且开启方自担内容保真责任。
   */
  readonly collapseBlank?: boolean;
}
