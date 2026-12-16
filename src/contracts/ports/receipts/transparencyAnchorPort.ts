import type { EvidenceAnchorReceipt } from './evidenceAnchorReceipt.ts';

/** 可选透明日志/批量时间锚端口（Rekor/SCITT/TSA 适配器实现；不绑定具体服务）。 */
export interface TransparencyAnchorPort {
  /**
   * 批量锚定 payload 摘要；远端失败可返回空数组或抛错，由 EvidenceAnchoring 有界降级。
   * @param payloadHashes 去重后的 SHA-256 摘要。
   * @returns 每项必须绑定请求中的摘要与其锚集合。
   */
  anchor(payloadHashes: readonly string[]): Promise<readonly EvidenceAnchorReceipt[]>;
}
