import { ModelPreflightError } from './modelPreflightError.ts';
import type {
ModelOutput,
ModelPort,
ModelRequest,
ModelUsage,
StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { TokenEstimator } from '../../../foundation/tokenEstimator.ts';
import { log } from '../../util/api/logging.ts';
import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import type { CostBudget } from './costBudget.ts';
import type { PriceSource } from './routePricing.ts';

/**
 * @beta
 * 成本预算装饰器（#S29）：fail-closed 包裹任意 `ModelPort`。
 *
 * - 调用前 `ensureWithin` 校验预算：已熔断则抛 `BudgetExceededError`，阻断支出；
 * - 调用成功后按返回的 `usage` 记账；**端点未回传 usage 时按本地 token 估算记账**并给
 *   `usage.estimated=true`（2026-10-21）。旧行为是直接不记账——预算显示 $0、硬熔断永不触发，
 *   比“估算”更危险；估算误差由该标记显式暴露，读方不得把它当精确值。
 *
 * 在重试器内部按次结算。失败时已有的用量即刻入账，缺少用量的成功响应在合并前单独估算。
 */
export class BudgetedModel implements ModelPort {
  /**
   * 缺省输出 token 上界。硬预算预占与发给模型的请求使用同一上限。
   *
   * 启用 `costBudgetUsd` 但既没配 `ATTESTKERN_MAX_OUTPUT_TOKENS` 也没配回合 token 预算时，
   * 请求上没有 `maxOutputTokens` ⇒ `CostBudget` 无法给出费用上界而拒绝**每一次**调用。
   * 缺省按 4096 预占（常见模型单次输出量级），实际花费仍按端点 usage 事后入账；
   * 显式请求值优先。
   */
  public static readonly DEFAULT_OUTPUT_TOKEN_CAP = 4096;

  /** 装饰后模型名称（透传内部模型名）。 */
  public readonly name: string;
  /** 缺 usage 时的本地估算器（仅预算记账用，不影响上下文预算）。 */
  private readonly estimator = new TokenEstimator();

  public constructor(
    private readonly inner: ModelPort & { readonly billingModel?: string; readonly billingResource?: string },
    private readonly budget: CostBudget,
    /** 预占用的输出 token 上界（缺省 {@link DEFAULT_OUTPUT_TOKEN_CAP}）。 */
    public readonly defaultOutputTokens: number = BudgetedModel.DEFAULT_OUTPUT_TOKEN_CAP,
    billingModel: string = inner.billingResource ?? inner.billingModel ?? inner.name,
  ) {
    // 路由的显式单价优先。资源名未定价时使用适配器解析出的计费型号。
    this.name = inner.billingModel && budget.priceSourceFor(billingModel) === 'fallback'
      ? inner.billingModel : billingModel;
  }

  /** 旧的单模型 stream 可回退到 generate，路由选择时只认底层真实能力。 */
  public get supportsStreaming(): boolean {
    return this.inner.stream !== undefined;
  }

  /** 路由诊断与实际扣费使用同一份定价表。 */
  public get priceSource(): PriceSource {
    return this.budget.priceSourceFor(this.name);
  }

  /**
   * 生成（预算熔断优先）：调用前校验预算、成功后按 usage 记账（缺 usage 用估算）。
   * @param request 模型请求
   * @returns 模型输出（含 usage 供记账）
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    return await this.runMetered(request, bounded => this.inner.generate(bounded));
  }

  /**
   * 流式生成（预算熔断优先）：无原生 stream 时回退 generate 并记账。
   * @param request   模型请求
   * @param callbacks 流式回调
   * @returns 模型输出（含 usage 供记账）
   */
  public async stream(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> {
    return await this.runMetered(request, bounded =>
      this.inner.stream?.(bounded, callbacks) ?? this.inner.generate(bounded),
    );
  }

  private async runMetered(
    request: ModelRequest, execute: (bounded: ModelRequest) => Promise<ModelOutput>,
  ): Promise<ModelOutput> {
    const estimatedPrompt = this.estimator.reserveInput(request);
    // 预占必须有输出上界：请求未给时用缺省 cap，避免「只配 costBudgetUsd」让每次调用都失败。
    const outputCap = request.maxOutputTokens ?? this.defaultOutputTokens;
    const bounded = this.budget.blocking && request.maxOutputTokens === undefined
      ? { ...request, maxOutputTokens: outputCap } : request;
    return await this.budget.runMetered(this.name, estimatedPrompt, outputCap, async reservation => {
      request.signal?.throwIfAborted();
      let output: ModelOutput;
      try { output = await execute(bounded); }
      catch (error) {
        const usage = error instanceof ModelCallError ? error.usage : undefined;
        if (!(error instanceof ModelPreflightError) && !(error instanceof ModelCallError && error.attempts === 0 && !usage)) {
          this.budget.observe(this.name, usage, reservation);
        }
        throw error;
      }
      return this.account(request, output, reservation);    });
  }

  /**
   * 记账并把估算出的 usage 附加回输出（让上层事件/UI 也能看到 estimated 标记）。
   * @param request 本次请求。
   * @param out 模型输出。
   * @returns 带 usage 的输出（原样 usage 优先）。
   */
  private account(request: ModelRequest, out: ModelOutput, reservation: number): ModelOutput {
    const usage = out.usage ?? this.estimate(request, out);
    // 响应已收齐：缺实测用量或单价不可信时费用待核对（EX-02 台账记 pending-reconcile）。
    this.budget.observe(this.name, usage, reservation, 'response-complete');
    if (out.usage === undefined) {
      log.warn('model.usage.estimated', {
        model: this.name,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      });
      return { ...out, usage };
    }
    return out;
  }

  /**
   * 本地 token 估算（粗粒度，仅用于成本预算兜底）。
   * @param request 本次请求（message 正文 + 工具调用参数字节）。
   * @param out 模型输出。
   * @returns 标记 estimated 的用量。
   */
  private estimate(request: ModelRequest, out: ModelOutput): ModelUsage {
    const promptTokens = this.estimator.estimateMessages(request.messages);
    const completionText = `${out.text ?? ''}${
      out.toolCalls === undefined ? '' : JSON.stringify(out.toolCalls)
    }`;
    const completionTokens = this.estimator.estimate(completionText);
    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      estimated: true,
    };
  }
}
