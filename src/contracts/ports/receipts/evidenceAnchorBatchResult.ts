import type { EvidenceEnvelope } from './evidenceEnvelope.ts';

/** 批量锚定结果：失败不阻断主流程，未锚定摘要显式列出。 */
export interface EvidenceAnchorBatchResult {
  readonly envelopes: readonly EvidenceEnvelope[];
  readonly anchoredPayloadHashes: readonly string[];
  readonly unanchoredPayloadHashes: readonly string[];
  readonly rejectedReceipts: number;
  readonly problems: readonly string[];
}
