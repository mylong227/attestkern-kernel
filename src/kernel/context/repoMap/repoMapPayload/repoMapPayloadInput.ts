import type { IndexedCorpus } from "../../contextEngine.ts";
import { type SymbolNode } from "../repoMap.ts";

/** 载荷组装输入。 */
export interface RepoMapPayloadInput {
  /** 已索引语料（提供符号表与分词口径）。 */
  readonly corpus: IndexedCorpus;
  /** 已按相关度降序的命中文件 rel 列表（**已截断到预算**）。 */
  readonly files: readonly string[];
  /** 已按相关度降序的命中符号（`# Relevant Symbols` 段）。 */
  readonly symbols: readonly SymbolNode[];
  /** 查询原文（用于抽取内容词，决定第 4..8 档列哪些符号名）。 */
  readonly query: string;
}
