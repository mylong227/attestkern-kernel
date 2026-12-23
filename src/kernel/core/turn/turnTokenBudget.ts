import type { ModelRequest, ModelOutput } from '../../../contracts/ports/model/model.ts';
import { TokenEstimator } from '../../../foundation/tokenEstimator.ts';
import { TokenBudgetExceededError } from './tokenBudgetExceededError.ts';
import type { TurnCallKind } from './turnTokenBudget/turnCallKind.ts';
export type { TurnCallKind } from './turnTokenBudget/turnCallKind.ts';

/** Per-turn accounting, sharing the existing soft/hard budget boundary；回合内的**唯一账本**：预算扣减与端点上报的实测用量都只在 {@link TurnTokenBudget.record} 一处入账。 */
export class TurnTokenBudget {
  private limit: number = 0;
  private reserve: number = 0;
  private consumed: number = 0;
  private measured: number = 0;
  private promptFactor: number = 1;
  private outputTokens: number = 1;
  private nextRequestTokens: number = 0;
  /** 请求对象 → 输入的本地估算（同一请求先放行后入账，只估一遍；随请求对象回收）。 */
  private readonly inputs = new WeakMap<ModelRequest, number>();
  public constructor(private readonly estimator: TokenEstimator) {}
  public configure(limit: number, soft: number): void {
    this.limit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
    this.reserve = soft > 0 && soft < this.limit ? this.limit - Math.floor(soft) : 0;
  }
  /** 端点上报的 token 累计（未上报的调用不计；没配预算的回合同样累计）。 */
  public get measuredTokens(): number { return this.measured; }
  public outputLimit(request: ModelRequest, kind: TurnCallKind = 'step'): number | undefined {
    if (this.limit === 0) return request.maxOutputTokens;
    const spent = kind === 'auxiliary' ? this.estimator.reserveInput(request) : this.inputTokens(this.estimateInput(request));
    const available = Math.floor(this.limit - this.consumed - spent - (kind === 'step' ? this.reserve : 0));
    if (available <= 0) throw new TokenBudgetExceededError(this.limit, this.consumed);
    return Math.min(request.maxOutputTokens ?? available, available);
  }
  /** 入账一次调用：实测口径无条件累计，预算口径按用途扣减。 */
  public record(request: ModelRequest, output: ModelOutput, kind: TurnCallKind = 'step'): void {
    const total = output.usage?.totalTokens;
    const reported = total !== undefined && Number.isFinite(total) && total >= 0 ? total : undefined;
    this.measured += reported ?? 0; // 实测口径与预算无关：没配预算的回合也要如实累计。
    if (this.limit === 0) return;
    const auxiliary = kind === 'auxiliary';
    const prompt = output.usage?.promptTokens;
    const estimated = auxiliary ? 0 : this.estimateInput(request);
    if (!auxiliary && (output.attempts ?? 1) === 1 && prompt !== undefined && Number.isFinite(prompt) && prompt > 0 && estimated > 0 && output.usage?.estimated !== true) {
      this.promptFactor = Math.max(this.promptFactor, prompt / estimated);
    }
    const completion = output.usage?.completionTokens;
    if (!auxiliary && (output.attempts ?? 1) === 1 && completion !== undefined && Number.isFinite(completion) && completion > 0) this.outputTokens = Math.max(this.outputTokens, completion);
    this.consumed += reported ?? ((auxiliary ? this.estimator.reserveInput(request) : this.inputTokens(estimated)) + this.estimator.estimate(`${output.text ?? ''}${output.reasoning ?? ''}${JSON.stringify(output.toolCalls ?? [])}`));
    if (!auxiliary) this.nextRequestTokens = this.inputTokens(estimated) + this.outputTokens;
  }
  /** 入账派生用量（子代理/工作流）：实测与预算口径一起前进，不参与 prompt 校准。 */
  public recordDerived(tokens: number): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    const value = Math.floor(tokens);
    this.measured += value;
    this.consumed += value;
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
  /** 输入的本地估算（未乘校准因子）。 */
  private estimateInput(request: ModelRequest): number {
    const input = this.inputs.get(request) ?? this.estimator.estimateMessages(request.messages) + this.estimator.estimate(JSON.stringify(request.tools));
    this.inputs.set(request, input);
    return input;
  }
  /** 本地估算乘上校准因子（端点上报的 prompt 高于本地估算时按高者算）。 */
  private inputTokens(input: number): number {
    return Math.ceil(input * this.promptFactor);
  }
}
