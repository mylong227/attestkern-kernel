import type { SymbolNode } from "../repoMap/repoMap.ts";

/** 融合排序结果：入选文件（rel 路径，按融合分降序）与符号（已截断到预算）。 */
export interface RankedRepoMap {
  /** 入选文件 rel 路径（已截断到 fileK）。 */
  readonly files: readonly string[];
  /**
   * 融合后的**完整**文件排名（未按 fileK 截断）。
   * 供第二段精排当候选池：重排只能在**入池候选**里换位，池子截断得越早、重排可动的余地越小
   * （实测教训：候选池只取 BM25 文件路 top-20 时，重排后命中率 66.7%；放成完整 fileScore 池后 75.8%）。
   */
  readonly allFiles: readonly string[];
  /** 入选符号（已截断到 symK）。 */
  readonly symbols: readonly SymbolNode[];
}
