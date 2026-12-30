import { createHash } from 'node:crypto';
import { VerificationScope } from '../../../foundation/verificationScope.ts';
import type { ReviewSummary } from '../../../contracts/ports/runtime/completionGate/reviewSummary.ts';
import { CancelledError } from '../../../foundation/cancelledError.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { StepCancellation } from '../../../foundation/stepCancellation.ts';
import { EvidenceLedger } from '../evidenceLedger.ts';
import { HarnessTexts } from '../harnessTexts/harnessTexts.ts';
import { TokenBudgetExceededError } from '../turn/tokenBudgetExceededError.ts';
import type { CompletionClaim } from './turnCompletionJudge/completionClaim.ts';
import type { TurnCompletionJudgeOptions } from './turnCompletionJudge/turnCompletionJudgeOptions.ts';

/** 只对本轮可追踪的补丁作出审查结论。验证、保存和其他交付约束不由这里放行。 */
export class TurnReview {
  private readonly required: boolean;

  public constructor(private readonly options: Pick<TurnCompletionJudgeOptions,
    'recorder' | 'reviewer' | 'reviewBlock' | 'turnDiff'
  >) {
    this.required = options.reviewBlock === true;
  }

  /** 仅对同一强制策略下已知阻断且实际改过的补丁安排一次复审。 */
  public changedAfterBlock(claim: CompletionClaim, sessionId: string): boolean {
    const previous = claim.review;
    if (!this.required || !previous?.required || !previous.blocking || previous.coverage !== 'complete'
      || !previous.revision || !previous.patchId || claim.reviewRetryUsed) return false;
    const patch = this.inspect(sessionId).patchId;
    return patch !== undefined && patch !== previous.patchId;
  }

  /** 审查时不传父会话上下文，只提供已授权的统一差异及本轮目标。 */
  public async assess(claim: CompletionClaim, sessionId: string, signal?: AbortSignal): Promise<string | undefined> {
    const { reviewer, recorder } = this.options;
    const input = this.inspect(sessionId);
    if (input.summary !== undefined) {
      this.record(claim, input.summary);
      return undefined;
    }
    const { diff, patchId } = input;
    const base = { schemaVersion: 1 as const, required: this.required, patchId };
    if (!reviewer) {
      this.record(claim, { ...base, state: 'skipped', coverage: 'unknown', reason: 'reviewer-disabled' });
      return undefined;
    }
    try {
      StepCancellation.throwIfCancelled(signal);
      const postimages = this.options.turnDiff?.postimageDigests?.(sessionId);
      const revision = postimages?.size ? await reviewer.observeRevision?.(signal, postimages) : undefined;
      StepCancellation.throwIfCancelled(signal);
      if (claim.reviewRetryUsed && (!revision || revision === claim.review?.revision || patchId === claim.review?.patchId)) {
        this.record(claim, { ...base, state: 'stale', coverage: 'unknown', reason: 'revision-unconfirmed' });
        return undefined;
      }
      if (reviewer.observeRevision && !revision) {
        this.record(claim, { ...base, state: 'partial', coverage: 'partial', reason: 'unobserved-input' });
        return undefined;
      }
      const report = await reviewer.review({
        signal, diff, goal: recorder.lastUserText() ?? HarnessTexts.review('fallbackGoal'),
      });
      StepCancellation.throwIfCancelled(signal);
      const attempt = { ...base, reviewer: report.reviewer };
      if (!report.ok && (!report.partial || !report.findings.length)) {
        this.record(claim, { ...attempt, state: 'error', coverage: 'unknown', reason: 'unparsable' });
        return this.required ? HarnessTexts.review('unparsable') : undefined;
      }
      const blocking = report.findings.filter(item => item.severity === 'blocker' || item.severity === 'major');
      const severities = { blocker: 0, major: 0, minor: 0, nit: 0 };
      for (const item of report.findings) severities[item.severity]++;
      const detail = { ...attempt, findings: report.findings.length, blocking: blocking.length, severities };
      if (!revision || report.partial || this.options.turnDiff?.isValid?.(sessionId) !== true) {
        this.record(claim, {
          ...detail, state: 'partial', coverage: 'partial', reason: report.partial ? 'partial-report' : 'unobserved-input',
        });
      } else {
        this.record(claim, {
          ...detail, revision, coverageId: VerificationScope.paths([...postimages!.keys()]),
          state: report.findings.length ? 'findings' : 'completed',
          coverage: 'complete', reason: 'reviewed-patch',
        });
      }
      if (blocking.length === 0) return undefined;
      return blocking.map(item =>
        `- [${item.severity}] ${item.file}${item.line === undefined ? '' : ':' + String(item.line)} — ${item.issue}\n  证据：${item.evidence}`,
      ).join('\n');
    } catch (error) {
      StepCancellation.throwIfCancelled(signal);
      if (CancelledError.is(error)) throw error;
      const budget = error instanceof TokenBudgetExceededError;
      if (budget) recorder.diagnostics?.warn('turn.review.budget_skipped', { sessionId });
      recorder.diagnostics?.warn('turn.review.failed', { error: ErrorMessage.of(error) });
      this.record(claim, { ...base, state: 'error', coverage: 'unknown', reason: budget ? 'budget' : 'review-failed' });
      return this.required ? ErrorMessage.of(error) : undefined;
    }
  }

  /** 差异跟踪器重置前校验补丁身份。预算、挂起等未走审查的收尾也必须明确覆盖缺口。 */
  public freeze(claim: CompletionClaim, sessionId: string): void {
    const input = this.inspect(sessionId);
    if (!claim.review) {
      this.record(claim, input.summary ?? {
        schemaVersion: 1, required: this.required, state: 'skipped', coverage: 'unknown', reason: 'not-dispatched',
        patchId: input.patchId,
      });
      return;
    }
    const prior = claim.review;
    if (prior.patchId !== input.patchId || (prior.state === 'not-needed' && input.summary?.state !== 'not-needed')) {
      this.record(claim, { ...prior, state: 'stale', coverage: 'unknown', reason: 'patch-changed' });
    }
  }

  /** 审查后的外部编辑不会推进工具跟踪器，必须再读实际工作区。 */
  public async confirm(claim: CompletionClaim, signal?: AbortSignal): Promise<void> {
    const prior = claim.review;
    if (!prior?.revision || prior.state === 'stale') return;
    const current = await this.options.reviewer?.observeRevision?.(signal);
    StepCancellation.throwIfCancelled(signal);
    if (prior.revision !== current) {
      this.record(claim, { ...prior, state: 'stale', coverage: 'unknown', reason: 'revision-changed' });
    }
  }

  private inspect(sessionId: string):
    | { readonly summary: ReviewSummary; readonly patchId?: never }
    | { readonly summary?: never; readonly diff: string; readonly patchId: string } {
    const tracker = this.options.turnDiff;
    const valid = tracker?.isValid?.(sessionId);
    const diff = valid === false ? undefined : tracker?.getUnifiedDiff(sessionId);
    if (diff?.trim()) return { diff, patchId: createHash('sha256').update(diff).digest('hex') };
    const empty = (valid === true && tracker?.changedCount(sessionId) === 0)
      || (!tracker && !EvidenceLedger.summarize(this.options.recorder.eventsSinceTurnStart()).hasToolCalls);
    const base = { schemaVersion: 1 as const, required: this.required };
    return { summary: empty
      ? { ...base, state: 'not-needed', coverage: 'complete', reason: 'no-tracked-changes' }
      : { ...base, state: 'skipped', coverage: 'unknown', reason: valid === false ? 'invalidated-diff' : 'missing-diff' } };
  }

  private record(claim: CompletionClaim, summary: ReviewSummary): void {
    claim.review = summary;
    if (this.required && summary.coverage !== 'complete' && claim.verificationState !== 'failed') {
      claim.verificationState = 'unverified';
    }
  }
}
