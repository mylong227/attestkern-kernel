import { type SymbolNode } from "../repoMap.ts";

/** 语料级符号视图（按文件分组，WeakMap 缓存）。 */
export interface CorpusSymbolView {
  /** 文件 rel → 该文件声明的符号。 */
  readonly byFile: ReadonlyMap<string, readonly SymbolNode[]>;
  /** 文件 rel → 各符号**名字的分词词集**（与 `byFile` 同序，惰性填充）。 */
  readonly nameTokens: Map<string, readonly ReadonlySet<string>[]>;
}
