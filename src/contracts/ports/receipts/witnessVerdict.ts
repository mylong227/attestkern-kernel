import type { ReceiptTrustTier } from './receiptTrustTier.ts';

/** 见证复核结论：档位与逐份证明的通过情况。 */
export interface WitnessVerdict {
  readonly tier: ReceiptTrustTier;
  readonly requiredQuorum: number;
  readonly validAttestations: number;
  readonly reasons: readonly string[];
}
