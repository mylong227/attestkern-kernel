import type { WorkflowHistory } from '../../../contracts/ports/autonomy/workflowHistory.ts';
import type { VerificationSummary } from '../../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import type { ReviewSummary } from '../../../contracts/ports/runtime/completionGate/reviewSummary.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { WorkflowCompletion } from '../../../foundation/workflowCompletion.ts';
import { CompletionEvidence } from '../../../foundation/completionEvidence.ts';
import { WorkflowSpecError } from '../workflowSpecError.ts';

/** 仅用于解释历史步骤。不可作为当前工作树的通过证据。 */
export class WorkflowEvidence implements WorkflowHistory {
  private static readonly digest = Shape.nullable(CompletionEvidence.digest);
  private static readonly fields = {
    schemaVersion: Shape.literal(1),
    verification: Shape.literal('not-run', 'inconclusive', 'failed', 'passed', 'stale', 'cancelled', 'unknown'),
    review: Shape.literal('not-needed', 'skipped', 'partial', 'completed', 'findings', 'error', 'stale', 'unknown'),
    coverage: Shape.literal('complete', 'partial', 'unknown'),
    verifiedRevision: WorkflowEvidence.digest,
    reviewedRevision: WorkflowEvidence.digest,
    patchId: WorkflowEvidence.digest,
    commandId: WorkflowEvidence.digest,
    blocked: Shape.optional(Shape.isBoolean),
    planId: Shape.optional(CompletionEvidence.digest),
    attemptId: Shape.optional(Shape.matching(/^test[-_a-zA-Z0-9]{1,128}$/u)),
    reviewReason: Shape.optional(Shape.matching(/^[a-z][a-z0-9-]{0,63}$/u)),
    verificationReason: Shape.optional(Shape.matching(/^[a-z][a-z0-9-]{0,63}$/u)),
  };
  private static readonly valid = Shape.objectOf(WorkflowEvidence.fields);

  public readonly schemaVersion = 1;

  public readonly verification: VerificationSummary['state'] | 'unknown';
  public readonly review: ReviewSummary['state'] | 'unknown';
  public readonly coverage: ReviewSummary['coverage'];
  public readonly verifiedRevision: string | null;
  public readonly reviewedRevision: string | null;
  public readonly patchId: string | null;
  public readonly commandId: string | null;

  public readonly blocked?: boolean | undefined;
  public readonly verificationReason?: string | undefined;

  public readonly reviewReason?: string | undefined;
  public readonly planId?: string | undefined;
  public readonly attemptId?: string | undefined;

  private constructor(record: WorkflowHistory) {
    this.attemptId = record.attemptId;
    this.planId = record.planId;
    this.reviewReason = record.reviewReason;
    this.blocked = record.blocked;
    this.verificationReason = record.verificationReason;
    this.verification = record.verification;
    this.review = record.review;
    this.coverage = record.coverage;
    this.verifiedRevision = record.verifiedRevision;
    this.reviewedRevision = record.reviewedRevision;
    this.patchId = record.patchId;
    this.commandId = record.commandId;
  }

  public static of(result: {
    readonly persisted?: boolean | undefined;
    readonly ok?: boolean;
    readonly verificationState?: string | undefined;
    readonly verification?: VerificationSummary | undefined;
    readonly review?: ReviewSummary | undefined;
  }): WorkflowEvidence | undefined {
    const { verification, review } = result;
    // 无验证协议的宿主必须明确返回已保存的成功结果。旧版仅有 done 的记录不满足该条件。
    const confirmedHost = result.persisted === true && result.ok === true && result.verificationState === undefined;
    if (!verification && !review && !confirmedHost) return undefined;
    const validVerification = verification?.schemaVersion === 1 && this.fields.verification(verification.state)
      && (verification.state !== 'passed' || CompletionEvidence.confirmed(verification));
    const verified = validVerification ? verification : undefined;
    const completeReview = CompletionEvidence.noChanges(review) || (CompletionEvidence.reviewed(review)
      && (verified?.state !== 'passed' || verified.revision === review?.revision));
    const validReview = review?.schemaVersion === 1 && this.fields.review(review.state)
      && this.fields.coverage(review.coverage) && (review.coverage === 'complete'
        || ['completed', 'findings', 'not-needed'].includes(review.state) ? completeReview : true);
    const reviewed = validReview ? review : undefined;
    return WorkflowEvidence.decode({
      schemaVersion: 1, verification: verified?.state ?? 'unknown', review: reviewed?.state ?? 'unknown',
      coverage: reviewed?.coverage ?? 'unknown',
      blocked: result.ok === false || WorkflowCompletion.isIncomplete({ verification, review, persisted: true })
        || Boolean(verification && !verified) || Boolean(review && !reviewed),
      ...(reviewed && this.fields.reviewReason(reviewed.reason) ? { reviewReason: reviewed.reason } : {}),
      ...(verified && this.fields.attemptId(verified.attemptId) ? { attemptId: verified.attemptId } : {}),
      ...(verified && this.fields.planId(verified.planId) ? { planId: verified.planId } : {}),
      ...(verified && this.fields.verificationReason(verified.reason) ? { verificationReason: verified.reason } : {}),
      verifiedRevision: CompletionEvidence.digest(verified?.revision) ? verified.revision : null,
      reviewedRevision: CompletionEvidence.digest(reviewed?.revision) ? reviewed.revision : null,
      patchId: CompletionEvidence.digest(reviewed?.patchId) ? reviewed.patchId : null,
      commandId: CompletionEvidence.digest(verified?.commandId) ? verified.commandId : null,
    });
  }

  public static decode(record: unknown): WorkflowEvidence {
    if (!this.valid(record) || Object.keys(record).some(key => !Object.hasOwn(this.fields, key))) {
      throw new WorkflowSpecError('步骤历史证据格式非法');
    }
    const passed = record.verification === 'passed';
    const reviewed = record.review === 'completed' || record.review === 'findings';
    const unchanged = record.review === 'not-needed';
    if ((passed && (!record.verifiedRevision || !record.commandId))
      || (reviewed && (!record.reviewedRevision || !record.patchId))
      || (unchanged && (record.reviewedRevision || record.patchId))
      || ((unchanged || reviewed) !== (record.coverage === 'complete'))
      || (passed && reviewed && record.verifiedRevision !== record.reviewedRevision)) {
      throw new WorkflowSpecError('步骤历史证据身份与状态不一致');
    }
    return new WorkflowEvidence(record);
  }
}
