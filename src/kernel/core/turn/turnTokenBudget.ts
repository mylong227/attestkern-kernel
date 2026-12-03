import type { ModelRequest, ModelOutput } from '../../../contracts/ports/model/model.ts';
import { TokenEstimator } from '../../context/tokenEstimator.ts';
import { TokenBudgetExceededError } from './tokenBudgetExceededError.ts';

/** Per-turn accounting, sharing the existing soft/hard budget boundary. */
export class TurnTokenBudget {
  private limit: number = 0;
  private reserve: number = 0;
  private consumed: number = 0;
  public constructor(private readonly estimator: TokenEstimator) {}
  public configure(limit: number, soft: number): void {
    this.limit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
    this.reserve = soft > 0 && soft < this.limit ? this.limit - Math.floor(soft) : 0;
  }
  public outputLimit(request: ModelRequest, finalizing: boolean): number | undefined {
    if (this.limit === 0) return request.maxOutputTokens;
    const available = Math.floor(this.limit - this.consumed - this.inputTokens(request) - (finalizing ? 0 : this.reserve));
    if (available <= 0) throw new TokenBudgetExceededError(this.limit, this.consumed);
    return Math.min(request.maxOutputTokens ?? available, available);
  }
  public record(request: ModelRequest, output: ModelOutput): void {
    if (this.limit === 0) return;
    const measured = output.usage?.totalTokens;
    this.consumed += measured !== undefined && Number.isFinite(measured) && measured >= 0 ? measured :
      this.inputTokens(request) + this.estimator.estimate(`${output.text ?? ''}${output.reasoning ?? ''}${JSON.stringify(output.toolCalls ?? [])}`);
  }
  private inputTokens(request: ModelRequest): number {
    return this.estimator.estimateMessages(request.messages) + this.estimator.estimate(JSON.stringify(request.tools));
  }
}
