import type { RetrievalHit } from './retrievalHit.ts';

/**
 * 逐层消融的一个评测用例。
 *
 * - `answer`：判定命中的答案锚文本（出现在某召回文本中即算命中）。
 * - `lists`：多路召回（第一路为 BM25 基线，其余为情境/语义/重排等增强路）。
 * - `candidates`：候选的投毒闸门投影（可选；缺省用命中 doc 直接投影为可信）。
 */
export interface RetrievalAblationCase {
  readonly id: string;
  readonly answer: string;
  readonly lists: readonly (readonly RetrievalHit[])[];
  readonly candidates?: readonly {
    readonly id: string;
    readonly text: string;
    readonly trust?: 'trusted' | 'untrusted' | undefined;
    readonly expiresAt?: string | undefined;
    readonly tombstonedAt?: string | undefined;
  }[] | undefined;
}
