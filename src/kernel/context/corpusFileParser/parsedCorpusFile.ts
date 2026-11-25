import { type SymbolNode } from "../repoMap/repoMap.ts";

/** 一次文件解析的产出（词项与符号；不含路径无关的装配信息）。 */
export interface ParsedCorpusFile {
  /** 文件级 BM25 文档词项（正文 tokenize ∪ 路径扩展词）。 */
  readonly fileDoc: string[];
  /** 正文 token 数（`corpus.files[i].tokens` 口径）。 */
  readonly tokenCount: number;
  /** 抽出的符号。 */
  readonly symbols: readonly SymbolNode[];
  /** 每个符号的 BM25 文档词项。 */
  readonly symbolDocs: string[][];
}
