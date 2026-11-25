import { Bm25Index } from "../../../search/bm25Index.ts";

/** 搜索阶段所需的语料切片（结构化子集）。 */
export interface SearchCorpusView {
  /** 索引时是否启用词形归并；查询侧据此同步选择分词器（两侧须一致）。 */
  readonly morph: boolean;
  /** 文件记录（按 id 索引；此处只需 rel）。 */
  readonly files: readonly { readonly rel: string }[];
  /** 符号级 BM25 索引。 */
  readonly symbolIndex: Bm25Index;
  /** 文件级 BM25 索引。 */
  readonly fileIndex: Bm25Index;
  /** 原始文件内容（rel → text），PRF 反馈集读取用。 */
  readonly fileText: ReadonlyMap<string, string>;
}
