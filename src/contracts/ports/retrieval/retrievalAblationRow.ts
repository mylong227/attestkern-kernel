import type { RetrievalAblationLayer } from './retrievalAblationLayer.ts';

/** 逐层消融的单层指标。 */
export interface RetrievalAblationRow {
  readonly layer: RetrievalAblationLayer;
  /** 命中数（answer 文本出现在 top-k 任一召回中的 case 数）。 */
  readonly hits: number;
  readonly cases: number;
  readonly recallAtK: number;
  readonly mrr: number;
  /** nDCG@k（二值相关性：答案锚文本命中即 rel=1，单相关文档口径）。 */
  readonly ndcgAtK: number;
  /** 每 case 注入字符数的 p95（token 代理口径，非 tokenizer 真值）。 */
  readonly p95InjectedChars: number;
  /** 注入到上下文的总字符数（token 代理口径）。 */
  readonly injectedChars: number;
  /** 被闸门拒绝的候选数（仅 gated 层非 0）。 */
  readonly dropped: number;
}
