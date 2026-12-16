import type { RetrievalAblationLayer } from './retrievalAblationLayer.ts';

/** 逐层消融的单层指标。 */
export interface RetrievalAblationRow {
  readonly layer: RetrievalAblationLayer;
  /** 命中数（answer 文本出现在 top-k 任一召回中的 case 数）。 */
  readonly hits: number;
  readonly cases: number;
  readonly recallAtK: number;
  readonly mrr: number;
  /** 注入到上下文的总字符数（token 代理口径）。 */
  readonly injectedChars: number;
  /** 被闸门拒绝的候选数（仅 gated 层非 0）。 */
  readonly dropped: number;
}
