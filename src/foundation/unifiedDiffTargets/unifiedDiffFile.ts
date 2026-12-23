import type { UnifiedDiffHunk } from "./unifiedDiffHunk.ts";

/** 补丁里的一个文件段。 */
export interface UnifiedDiffFile {
  /** 新增侧目标（已剥 `a/` `b/` 前缀）；`+++ /dev/null` 为空串。 */
  readonly targetFile: string;
  /** 旧侧目标（删除补丁的真实目标；无配对 `---` 头时为空串）。 */
  readonly oldFile: string;
  /** 该文件的 hunk 列表（按补丁内顺序）。 */
  readonly hunks: readonly UnifiedDiffHunk[];
}
