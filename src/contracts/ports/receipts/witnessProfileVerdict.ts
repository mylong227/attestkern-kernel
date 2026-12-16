import type { ReceiptTrustTier } from './receiptTrustTier.ts';
import type { WitnessProfile } from './witnessProfile.ts';
import type { WitnessProfileProblemCode } from './witnessProfileProblemCode.ts';

/** 见证 profile 封顶裁决：档位、采用的 profile、是否降级与机读原因。 */
export interface WitnessProfileVerdict {
  /** 封顶后的实际档位。 */
  readonly tier: ReceiptTrustTier;
  /** 实际采用的 profile（非法输入归一为 strict）。 */
  readonly profile: WitnessProfile;
  /** 是否相对 candidate 降档。 */
  readonly downgraded: boolean;
  /** 逐条机读原因；为空表示 candidate 原样通过。 */
  readonly reasons: readonly WitnessProfileProblemCode[];
}
