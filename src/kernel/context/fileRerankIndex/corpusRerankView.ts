import type { SymbolNode } from "../repoMap/repoMap.ts";

/**
 * 单个语料的惰性视图：文件 → 声明符号，以及文件 → 符号名词集（按需填充）。
 */
export interface CorpusRerankView {
  /** 文件 rel → 该文件声明的符号（索引期一次，O(符号数)）。 */
  readonly byFile: ReadonlyMap<string, readonly SymbolNode[]>;
  /** 文件 rel → 符号名词集（首次访问该文件时计算并缓存）。 */
  readonly nameTerms: Map<string, ReadonlySet<string>>;
}
