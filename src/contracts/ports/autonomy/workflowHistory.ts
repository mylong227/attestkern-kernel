import type { VerificationSummary } from '../runtime/completionGate/verificationSummary.ts';
import type { ReviewSummary } from '../runtime/completionGate/reviewSummary.ts';

/** 历史记录只能用于解释上次结果，不代表本次执行。 */
export interface WorkflowHistory {
  readonly schemaVersion: 1;
  readonly verification: VerificationSummary['state'] | 'unknown';
  readonly review: ReviewSummary['state'] | 'unknown';
  readonly coverage: ReviewSummary['coverage'];
  readonly verifiedRevision: string | null;
  readonly reviewedRevision: string | null;
  readonly patchId: string | null;
  readonly commandId: string | null;
  readonly blocked?: boolean | undefined;
  readonly verificationReason?: string | undefined;
  readonly reviewReason?: string | undefined;
  readonly attemptId?: string | undefined;
  readonly planId?: string | undefined;
}
