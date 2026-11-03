/**
 * 锚定端口（M5 立信）：把回执哈希锚进外部信任源（RFC 3161 TSA / OpenTimestamps）。
 *
 * 诚实语义：锚定失败（无网 / TSA 拒答）**不抛错也不伪造**——返回空数组，
 * 回执如实以 `anchors: []` 落账，复核判 `anchored:false`。
 */
import type { ReceiptAnchor } from './actionReceipt.ts';

export interface AnchorPort {
  /**
   * 为一条回执取锚。
   * @param payloadHash 回执载荷哈希（hex，被锚定的对象）。
   * @returns 锚数组（0..n）；取不到锚时为空数组（如实，不是编造）。
   */
  anchor(payloadHash: string): Promise<readonly ReceiptAnchor[]>;
}
