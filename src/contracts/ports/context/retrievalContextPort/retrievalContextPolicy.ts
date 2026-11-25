
/** 供给策略（声明式数据；出厂缺省 `defaults/kernel/retrieval-context.json`）。 */
export interface RetrievalContextPolicy {
  /** off = 完全关闭（缺省，零行为变更）；bm25 = 会话历史检索供给（BM25 后端）。 */
  readonly mode: 'off' | 'bm25';
  /** 单步最多注入条数（硬顶；预算降档时减半）。 */
  readonly maxSnippets: number;
  /** 注入 token 上界（共享 TokenEstimator 口径估算）。 */
  readonly maxTokens: number;
  /** 查询改写器（M66）：off = 不改写（缺省）；model = ModelPort 语义改写。 */
  readonly rewriter: 'off' | 'model';
  /** 检索精排器（M67）：off = 不精排（缺省）；model = ModelPort 语义精排（降档跳过）。 */
  readonly rerank: 'off' | 'model';
}
