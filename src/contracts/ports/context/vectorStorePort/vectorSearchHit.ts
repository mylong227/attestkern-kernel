
/** 一条向量检索命中。 */
export interface VectorSearchHit {
  /** 文档 id（与 `upsert` 时的 id 对应）。 */
  readonly id: string;
  /** 相似度得分（实现定义域；越高越相关）。 */
  readonly score: number;
}
