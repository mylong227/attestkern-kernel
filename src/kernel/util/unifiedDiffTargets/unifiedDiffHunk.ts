/** 一个 hunk（与 `PatchApplier` 的 `Hunk` 同构：旧侧锚点 + 声明行数 + 带前缀的体行）。 */
export interface UnifiedDiffHunk {
  /** 旧文件起始行号（1 起；`@@ -0,0` 新文件场景为 0）。 */
  readonly oldStart: number;
  /** 旧文件中被声明替换的行数。 */
  readonly oldCount: number;
  /** hunk 体行（含首字符前缀）。 */
  lines: string[];
}
