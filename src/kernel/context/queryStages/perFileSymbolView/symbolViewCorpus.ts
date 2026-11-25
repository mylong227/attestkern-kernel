import type { SymbolNode } from "../../repoMap/repoMap.ts";

/** 视图所需的语料切片（结构化子集）。 */
export interface SymbolViewCorpus {
  /** 符号全集（索引后不变）。 */
  readonly symbols: readonly SymbolNode[];
}
