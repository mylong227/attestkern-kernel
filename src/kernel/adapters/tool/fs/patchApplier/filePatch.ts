import type { Hunk } from "./hunk.ts";

/** 单个文件的补丁段。 */
export interface FilePatch {
  /** 目标文件路径（已剥 `a/` `b/` 前缀）；`/dev/null` 目标为空串。 */
  readonly targetFile: string;
  /** 该文件的 hunk 列表。 */
  readonly hunks: readonly Hunk[];
}
