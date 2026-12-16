import type { EvidenceAnchor } from './evidenceAnchor.ts';

/** 批量透明日志锚定返回的一项：绑定某个 payloadHash 的外部锚。 */
export interface EvidenceAnchorReceipt {
  readonly payloadHash: string;
  readonly anchors: readonly EvidenceAnchor[];
}
