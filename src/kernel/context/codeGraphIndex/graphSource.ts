import type { SymbolNode } from "../repoMap/repoMap.ts";

/** 构建图所需的最小语料视图（避免与 IndexedCorpus 形成循环类型依赖）。 */
export interface GraphSource {
  readonly symbols: readonly SymbolNode[];
  readonly fileText: ReadonlyMap<string, string>;
}
