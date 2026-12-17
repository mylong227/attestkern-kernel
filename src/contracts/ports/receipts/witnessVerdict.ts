import type { ReceiptTrustTier } from './receiptTrustTier.ts';
import type { WitnessProfile } from './witnessProfile.ts';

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
  /** 生效的见证策略档。 */
  readonly profile: WitnessProfile;
  /** 是否要求镜像见证者。 */
  readonly mirrorRequired: boolean;
  /** 镜像见证者是否已在有效证明中出现。 */
  readonly mirrorSatisfied: boolean;
  /** committed count 对账是否通过（未要求且未提供时为 true）。 */
  readonly committedCountVerified: boolean;
  /** 多份有效证明一致观察到的最小已提交条数（可选）。 */
  readonly committedCount?: number | undefined;
  readonly reasons: readonly string[];
}
