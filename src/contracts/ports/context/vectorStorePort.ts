
import type { VectorRecord } from "./vectorStorePort/vectorRecord.ts";
export type { VectorRecord } from "./vectorStorePort/vectorRecord.ts";
export type { VectorSearchHit } from "./vectorStorePort/vectorSearchHit.ts";

import type { VectorSearchHit } from "./vectorStorePort/vectorSearchHit.ts";

/** 向量存储端口（外部向量库对齐面；内核不内置实现）。 */
export interface VectorStorePort {
  /** 端口名（诊断呈现用，如 `pgvector` / `faiss-memory`）。 */
  readonly name: string;
  /**
   * 幂等写入/更新一批向量。
   * @param records 向量记录。
   * @returns 完成信号（异步外部 I/O）。
   */
  upsert(records: readonly VectorRecord[]): Promise<void>;
  /**
   * 最近邻检索。
   * @param query 查询向量。
   * @param k 返回条数上界。
   * @returns 按相似度降序的命中（不足 k 条时返回实际数量）。
   */
  search(query: readonly number[], k: number): Promise<readonly VectorSearchHit[]>;
  /**
   * 按 id 删除（可选：不支持删除的实现可省略）。
   * @param ids 要删除的 id 列表。
   * @returns 实际删除数。
   */
  remove?(ids: readonly string[]): Promise<number>;
}
