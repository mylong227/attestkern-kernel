
/** 可嵌入的文档单元（符号或文件）。 */
export interface RecallItem {
  /** 唯一 id（如 `sym:foo` 或 `file:src/a.ts`）。 */
  readonly id: string;
  /** 用于嵌入与展示的文本。 */
  readonly text: string;
}
