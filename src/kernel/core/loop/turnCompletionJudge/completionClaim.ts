import type { VerificationState } from '../../../../contracts/ports/runtime/completionGate/verificationState.ts';

/** 本回合的完成判定状态（就地更新，供闸门/reviewer/待办共用）。 */
export interface CompletionClaim {
  /** 完成闸门是否已用过（有界：每回合至多一次）。 */
  gated: boolean;
  /** 独立审查是否已用过（有界：每回合至多一次）。 */
  reviewed: boolean;
  /** 本回合的验证状态；`unverified` 不得读成通过。 */
  verificationState: VerificationState;
}
