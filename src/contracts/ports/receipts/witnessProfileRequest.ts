import type { ReceiptTrustTier } from './receiptTrustTier.ts';
import type { WitnessProfile } from './witnessProfile.ts';

/**
 * 见证 profile 封顶输入。
 *
 * @param candidate 见证 quorum 复核得出的档位（不直接采信，需经 profile 封顶）。
 * @param profile 宿主策略档；缺省按 strict 处理（fail-closed）。
 * @param hasExternalAnchor 是否有独立于见证者的外部时间锚（RFC3161 / Rekor 等）。
 * @param quorumSafe 见证阈值 2k−n>f 是否成立；false 时 candidate 已不可信。
 */
export interface WitnessProfileRequest {
  readonly candidate: ReceiptTrustTier;
  readonly profile?: WitnessProfile | undefined;
  readonly hasExternalAnchor: boolean;
  readonly quorumSafe: boolean;
}
