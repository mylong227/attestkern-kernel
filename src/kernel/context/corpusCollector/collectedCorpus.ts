import type { SymbolNode } from "../repoMap/repoMap.ts";
import type { CollectedFileRecord } from "./collectedFileRecord.ts";

/** 语料件累积结果（与 `ContextEngine.collectCorpus` 的历史返回值逐字一致）。 */
export interface CollectedCorpus {
  /** 相对路径 → 全文。 */
  readonly fileText: Map<string, string>;
  /** 文件记录（路径 + token 数）。 */
  readonly fileRecords: CollectedFileRecord[];
  /** 文件级 BM25 文档集。 */
  readonly fileDocs: string[][];
  /** 全部符号（跨文件连续编号）。 */
  readonly allSymbols: SymbolNode[];
  /** 符号级 BM25 文档集。 */
  readonly symbolDocs: string[][];
}
