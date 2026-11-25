
/** 供给审计报告（机读；经 `RETRIEVAL_SUPPLY_MARKER` 前缀落事件日志，不进模型上下文）。 */
export interface RetrievalSupplyReport {
  /** 本步策略档位。 */
  readonly mode: 'off' | 'bm25';
  /** 派生查询字符数（0 = 无真实 user 文本，未检索）。 */
  readonly queryChars: number;
  /** 本步查询是否被改写器重写（M66；缺省 false）。 */
  readonly rewritten: boolean;
  /** 本步候选是否被精排器重排（M67；缺省 false；降档/关闭时 false）。 */
  readonly reranked: boolean;
  /** 检索返回的命中数。 */
  readonly searched: number;
  /** 实际注入的片段（id + 得分；文本不落审计——正文已在事件历史里）。 */
  readonly injected: readonly { readonly sourceDocId: string; readonly score: number }[];
  /** 注入守卫丢弃数（fail-closed 计数）。 */
  readonly droppedByGuard: number;
  /** 预算裁剪跳过数（单条放不进剩余预算即整条跳过，不截半文）。 */
  readonly skippedByBudget: number;
  /** 是否处于预算降档（maxSnippets 减半）。 */
  readonly degraded: boolean;
}
