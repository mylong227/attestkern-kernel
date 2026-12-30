import type { VerificationState } from '../../../../contracts/ports/runtime/completionGate/verificationState.ts';
import type { VerificationSummary } from '../../../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import type { ReviewSummary } from '../../../../contracts/ports/runtime/completionGate/reviewSummary.ts';

/** 本回合的完成判定状态（就地更新，供闸门/reviewer/待办共用）。 */
export interface CompletionClaim {
  /** 完成闸门是否已用过（有界：每回合至多一次）。 */
  gated: boolean;
  /** 初次独立审查是否已派发。 */
  reviewed: boolean;
  /** 阻断前的独立结论，复审只能解除审查自己的阻断。 */
  priorReviewState?: VerificationState;
  reviewRetryUsed?: boolean;
  /** 本回合的验证状态；`unverified` 不得读成通过。 */
  verificationState: VerificationState;
  /** 最新受控尝试与修复前的失败，不能覆盖独立的证据或审查阻断。 */
  verification?: VerificationSummary;
  review?: ReviewSummary;
  priorGateState?: VerificationState;
  finalAttemptUsed?: boolean;
}
