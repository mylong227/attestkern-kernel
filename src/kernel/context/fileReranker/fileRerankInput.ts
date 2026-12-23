import type { IndexedCorpus } from '../contextEngine/indexedCorpus.ts';

/** 重排输入。 */
export interface FileRerankInput {
  /** 已索引语料。 */
  readonly corpus: IndexedCorpus;
  /** 查询原文。 */
  readonly query: string;
  /**
   * 第一段候选文件 rel 列表，**必须已按第一段得分降序**（下标 = 名次，1-based 即 `i + 1`）。
   */
  readonly candidates: readonly string[];
  /** 输出文件预算（Top-K）。 */
  readonly fileK: number;
  /**
   * 头部地板个数：把第一段前 N 个候选钉在原位。**缺省 0（不设地板）**——实测本语料上
   * 地板近乎无操作（见模块头「头部地板」节），故不引入需额外解释的常量；
   * 传 `fileK` 即完全不重排，供「第一段头部可信度高于重排」的语料使用。
   */
  readonly floor?: number;
}
