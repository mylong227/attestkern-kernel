
/** 一次改写结论。 */
export interface QueryRewriteResult {
  /** 改写后的查询（失败/跳过时 = 原查询——fail-closed 回退）。 */
  readonly query: string;
  /** 改写来源：model = 模型改写成功；skipped = 未改写（关/失败/空结果回退）。 */
  readonly source: 'model' | 'skipped';
}
