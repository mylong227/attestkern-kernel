import type { SymbolNode } from "../../repoMap/repoMap.ts";

/** 层化图阶段所需的语料切片（结构化子集）。 */
export interface LayeredCorpusView {
  /** 符号全集（与扩散分数按索引一一对应）。 */
  readonly symbols: readonly SymbolNode[];
  /** 原始文件内容（rel → text），层化图构建用。 */
  readonly fileText: ReadonlyMap<string, string>;
}
