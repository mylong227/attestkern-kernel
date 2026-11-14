/**
 * 向量存储端口（M72，广度）：外部向量库经此端口接入内核的**对齐面**——
 * 内核只认端口，不内置任何向量库实现（R5/R6 裁决延续：`RetrievalPort` 第三方
 * 实现仍是唯一外部检索入口，本端口扩展到**向量维度**）。
 *
 * 语义对齐：
 * - `upsert`：按 id 幂等写入/更新向量（与 BM25 `index` 同型）；
 * - `search`：以查询向量做最近邻检索，返回按相似度降序的 id + 得分（与 `RetrievalHit` 同型）；
 * - `remove`：按 id 删除（可选；不支持删除的实现可省略，同 `RetrievalPort.remove?`）。
 *
 * 实现纪律：
 * - 外部向量库实现由**宿主或第三方**提供（pgvector / FAISS / 自建内存等）；
 * - 本端口不承担嵌入编码（编码归 `EmbeddingPort`）——先 embed 后 upsert 的两步管线
 *   由调用方编排；
 * - 所有方法可异步（外部 I/O）；实现不得抛错到检索主流程（fail-closed 回退内路径）。
 */
/** 一条待写入/更新的向量记录。 */
export interface VectorRecord {
  /** 唯一 id（调用方生成，审计可回溯）。 */
  readonly id: string;
  /** 归一化向量（维度由实现约定，调用方与检索时保持一致）。 */
  readonly vector: readonly number[];
  /** 可选元数据（如来源标签；实现自由透传）。 */
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

/** 一条向量检索命中。 */
export interface VectorSearchHit {
  /** 文档 id（与 `upsert` 时的 id 对应）。 */
  readonly id: string;
  /** 相似度得分（实现定义域；越高越相关）。 */
  readonly score: number;
}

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
