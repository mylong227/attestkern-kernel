
/** 出厂缺省（defaults/kernel/retrieval-context.json 的形状）。 */
export interface FactoryDefaults {
  readonly mode: 'off' | 'bm25';
  readonly maxSnippets: number;
  readonly maxTokens: number;
  readonly rewriter: 'off' | 'model';
  readonly rerank: 'off' | 'model';
}
