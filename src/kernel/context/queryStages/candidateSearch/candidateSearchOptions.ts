
/** 搜索阶段选项（透传 `query()` 的对应字段）。 */
export interface CandidateSearchOptions {
  /** 伪相关反馈（PRF / RM3 风格查询扩展）。 */
  readonly prf?: boolean;
  /** BM25 `k1` 的打分期覆盖（调参扫描用）；缺省用索引构造期取值。 */
  readonly bm25K1?: number;
  /** BM25 `b` 的打分期覆盖（调参扫描用）；缺省用索引构造期取值。 */
  readonly bm25B?: number;
}
