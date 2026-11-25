
/**
 * @beta
 * 隔离工作树里的改动快照（回并 / 审计用）。
 */
export interface WorktreeChanges {
  /** 改动的相对路径（含未跟踪文件）。 */
  readonly files: readonly string[];
  /** 相对 HEAD 的 unified diff（含未跟踪文件；二进制带 `--binary` 标记）。 */
  readonly patch: string;
  /** patch 是否因超过上限被截断（`files` 仍然完整）。 */
  readonly truncated: boolean;
}
