import type { CompletionClaim } from '../loop/turnCompletionJudge.ts';
import type { StepOutcome } from '../stepTypes/stepOutcome.ts';

/** 每次 run 独享的进度。失败重试不占已完成步数，重试额度由整个回合共享。 */
export class TurnProgress {
  public static readonly MAX_STEP_RETRIES = 2;
  public static readonly MAX_CONSECUTIVE_EMPTY = 3;
  public readonly claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
  public readonly nudgedViolations = new Set<string>();
  public todoReminded = false;
  public softBudgetNudged = false;
  private retries = 0;
  private completed = 0;
  private emptyStreak = 0;

  public get steps(): number { return this.completed; }
  public get consecutiveEmpty(): number { return this.emptyStreak; }

  public recordStep(outcome: StepOutcome): void {
    this.completed += 1;
    this.emptyStreak = outcome === 'empty' ? this.emptyStreak + 1 : 0;
  }

  public reserveRetry(): number | undefined {
    if (this.retries >= TurnProgress.MAX_STEP_RETRIES) return undefined;
    this.retries += 1;
    return this.retries;
  }
}
