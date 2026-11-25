import type { ScoredId } from "./scoredId.ts";

/** 搜索阶段产物。 */
export interface CandidateSearchResult {
  /** 符号路 BM25 命中（Top-60）。 */
  readonly bm25SymHits: readonly ScoredId[];
  /** 文件路 BM25 命中（Top-20）。 */
  readonly fileHits: readonly ScoredId[];
}
