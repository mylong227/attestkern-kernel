import type { ModelRequest, ModelOutput } from '../../../contracts/ports/model/model.ts';
import { TokenEstimator } from '../../context/tokenEstimator.ts';
import { TokenBudgetExceededError } from './tokenBudgetExceededError.ts';

/** Per-turn accounting, sharing the existing soft/hard budget boundary. */
export class TurnTokenBudget {
  private limit: number = 0;
  private reserve: number = 0;
  private consumed: number = 0;
  private promptFactor: number = 1;
  private outputTokens: number = 1;
  private nextRequestTokens: number = 0;
  public constructor(private readonly estimator: TokenEstimator) {}
  public configure(limit: number, soft: number): void {
    this.limit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
    this.reserve = soft > 0 && soft < this.limit ? this.limit - Math.floor(soft) : 0;
  }
  public outputLimit(request: ModelRequest, finalizing: boolean, auxiliary = false): number | undefined {
    if (this.limit === 0) return request.maxOutputTokens;
    const input = auxiliary ? this.estimator.reserveInput(request) : this.inputTokens(request);
    const available = Math.floor(this.limit - this.consumed - input - (finalizing ? 0 : this.reserve));
    if (available <= 0) throw new TokenBudgetExceededError(this.limit, this.consumed);
    return Math.min(request.maxOutputTokens ?? available, available);
  }
  public record(request: ModelRequest, output: ModelOutput, auxiliary = false): void {
    if (this.limit === 0) return;
    const prompt = output.usage?.promptTokens;
    const estimated = this.estimateInput(request);
    if (!auxiliary && (output.attempts ?? 1) === 1 && prompt !== undefined && Number.isFinite(prompt) && prompt > 0 && estimated > 0 && output.usage?.estimated !== true) {
      this.promptFactor = Math.max(this.promptFactor, prompt / estimated);
    }
    const measured = output.usage?.totalTokens;
    const completion = output.usage?.completionTokens;
    if (!auxiliary && (output.attempts ?? 1) === 1 && completion !== undefined && Number.isFinite(completion) && completion > 0) this.outputTokens = Math.max(this.outputTokens, completion);
    this.consumed += measured !== undefined && Number.isFinite(measured) && measured >= 0 ? measured :
      (auxiliary ? this.estimator.reserveInput(request) : this.inputTokens(request)) + this.estimator.estimate(`${output.text ?? ''}${output.reasoning ?? ''}${JSON.stringify(output.toolCalls ?? [])}`);
    if (!auxiliary) this.nextRequestTokens = this.inputTokens(request) + this.outputTokens;
  }
  public get nearSoftLimit(): boolean {
    return this.reserve > 0 && this.consumed + this.nextRequestTokens >= this.limit - this.reserve;
  }
  /** After the warning, the current task can use the margin; the hard limit remains unchanged. */
  public enterWrapUp(): void { this.reserve = 0; }
  /** Remaining request capacity for one bounded context-compaction attempt. */
  public contextLimit(maxOutputTokens?: number): number | undefined {
    if (this.limit === 0) return undefined;
    return Math.max(0, Math.floor((this.limit - this.consumed - this.reserve - (maxOutputTokens ?? this.outputTokens)) / this.promptFactor));
  }
  private inputTokens(request: ModelRequest): number {
    return Math.ceil(this.estimateInput(request) * this.promptFactor);
  }
  private estimateInput(request: ModelRequest): number {
    return this.estimator.estimateMessages(request.messages) + this.estimator.estimate(JSON.stringify(request.tools));
  }
}
