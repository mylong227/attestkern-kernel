import type { ReceiptTrustTier } from './receiptTrustTier.ts';

/** 见证复核结论：档位与逐份证明的通过情况。 */
export interface WitnessVerdict {
  readonly tier: ReceiptTrustTier;
  /** 配置的不同见证者总数 n（按 id 去重）。 */
  readonly totalWitnesses: number;
  readonly requiredQuorum: number;
  /** 需容忍的不诚实见证者数 f。 */
  readonly faultTolerance: number;
  /** 是否满足 2k-n>f 的安全阈值。 */
  readonly thresholdSafe: boolean;
  readonly validAttestations: number;
  readonly reasons: readonly string[];
}
