
/** 内存 BM25 索引的有界策略（2026-11-10 内存审计）。 */
export interface Bm25MemoryIndexOptions {
  /** 最多保留的文档条数（缺省 {@link Bm25MemoryIndex.DEFAULT_MAX_DOCS}）。 */
  readonly maxDocs?: number;
  /** 最多保留的正文总字符数（缺省 {@link Bm25MemoryIndex.DEFAULT_MAX_CHARS}）。 */
  readonly maxChars?: number;
}
