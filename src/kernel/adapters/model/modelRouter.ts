import type {
  ModelMessage,
  ModelUsage,
  ModelOutput,
  ModelPort,
  ModelRequest,
  StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { CancelledModelCallError } from './cancelledModelCallError.ts';
import { RetryingModel } from './retryingModel.ts';
import { TokenCount } from '../../core/api/tokens.ts';
import { TokenEstimator } from '../../../foundation/tokenEstimator.ts';
import { BudgetExceededError } from '../../../contracts/ports/model/model.ts';
import { ArrayAt } from '../../../foundation/arrayAt.ts';

import type { ModelRouterOptions } from '../../../contracts/ports/model/modelRouterOptions.ts';
import { Ucb1Bandit } from '../../util/api/resilience.ts';
import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

export type { RouterEntry } from '../../../contracts/ports/model/routerEntry.ts';
export type { RouterStrategy } from '../../../contracts/ports/model/routerStrategy.ts';
export type { ModelRouterOptions } from '../../../contracts/ports/model/modelRouterOptions.ts';

/** 「写/实现」类任务关键词（不区分大小写）。 */
const BY_TASK_CODE_PATTERN = /代码|实现|写|code|implement/i;
/** 「推理/分析」类任务关键词（不区分大小写）。 */
const BY_TASK_REASON_PATTERN = /推理|分析|为什么|reason|analyze/i;

/**
 * 智能模型路由：对外表现为单一 ModelPort（实现 generate / 可选的 stream），
 * 按策略把请求转发到 entries 中的某个底层适配器。
 *
 * fail-closed：entry 为空、策略非法、或 health-fallback 全失败时一律安全报错，不静默放行。
 */
export class ModelRouter implements ModelPort {
  /** 适配器名，与端口契约一致：固定为 'model-router'。 */
  public readonly name = 'model-router';

  /** 轮询游标。 */
  private cursor = 0;
  /** 最近一次路由理由（OBS-02：日志/诊断可解释）。 */
  private lastSelectionReason = '';
  /** 各模型累计成本（USD），least-cost 用。 */
  private readonly spend: Map<string, number> = new Map();
  /** UCB1 自适应路由的臂统计（仅 ucb1 策略使用）。 */
  private readonly bandit: Ucb1Bandit;
  /** by-context 的 token 估算器（与全仓记账同一口径）。 */
  private readonly estimator = new TokenEstimator();

  public constructor(
    /** 路由配置：候选模型与选择策略（entries 为空时构造抛错）。 */
    private readonly options: ModelRouterOptions,
  ) {
    if (options.entries.length === 0) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `ModelRouter 需要至少一个 entry（fail-closed）`);
    }
    this.bandit = new Ucb1Bandit(options.entries.length);
  }

  /** 生成响应：按策略选择底层适配器并转发，成功后记账。
   * @param request 模型请求（原样透传给选中的适配器）。
   * @returns 底层适配器的输出；health-fallback 策略下依次降级，全失败时抛最后一个错误。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    return this.route(request);
  }

  public stream(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> {
    return this.route(request, callbacks);
  }

  private route(request: ModelRequest, callbacks?: StreamCallbacks): Promise<ModelOutput> {
    if (this.options.strategy === 'health-fallback') return this.generateWithFallback(request, callbacks);
    const index = this.select(request);
    const entry = ArrayAt.at(this.options.entries, index);
    const started = Date.now();
    if (callbacks && !entry.adapter.stream) throw new AttestError(ErrorCode.NOT_SUPPORTED, `${entry.model} 不支持 stream`);
    const call = callbacks ? entry.adapter.stream!(request, callbacks) : entry.adapter.generate(request);
    return call.then((output) => {
      this.recordBandit(index, true, Date.now() - started);
      this.account(entry.model, output.usage);
      return output;
    }, (error: unknown) => {
      this.recordBandit(index, false, Date.now() - started);
      if (error instanceof ModelCallError) this.account(entry.model, error.usage);
      throw error;
    });
  }

  private account(model: string, usage?: ModelUsage): void {
    if (usage) this.recordUsage(model, usage.promptTokens, usage.completionTokens);
  }

  /**
   * 最近一次路由理由（OBS-02）：`by-context` 写估算与选中模型，`by-role` 写角色与选中/回退模型；
   * 其它策略为空串。
   * @returns 可读理由。
   */
  public get routeReason(): string {
    return this.lastSelectionReason;
  }

  /** 按策略选出底层 entry 下标（entry 非空，下标必然有效）。
   * @param request 模型请求（by-task 策略需要读消息内容匹配关键词）。
   * @returns 选中的路由条目下标。
   */
  private select(request: ModelRequest): number {
    switch (this.options.strategy) {
      case 'least-cost':
        return this.selectLeastCost();
      case 'by-task':
        return this.selectByTask(request);
      case 'by-context':
        return this.selectByContext(request);
      case 'by-role':
        return this.selectByRole(request);
      case 'ucb1':
        return this.selectUcb1();
      case 'round-robin':
      default:
        return this.nextRoundRobin();
    }
  }

  /**
   * UCB1：选择「平均奖励 + 探索上界」最大的手臂。
   * @returns 选中的 entry 下标。
   */
  private selectUcb1(): number {
    const index = this.bandit.select();
    const stats = this.bandit.statsOf(index);
    this.lastSelectionReason =
      `ucb1 chosen=${ArrayAt.at(this.options.entries, index).model} ` +
      `pulls=${String(stats.pulls)} mean=${stats.mean.toFixed(3)}`;
    return index;
  }

  /**
   * 记录一次 UCB1 奖励：成功且越快奖励越高；失败为 0。
   * @param index 被选中的 entry 下标。
   * @param success 是否成功。
   * @param latencyMs 本次耗时（毫秒）。
   * @returns 无返回值。
   */
  private recordBandit(index: number, success: boolean, latencyMs: number): void {
    if (this.options.strategy !== 'ucb1') return;
    const reward = success ? 1 / (1 + Math.max(0, latencyMs) / 1000) : 0;
    this.bandit.record(index, reward);
  }

  /** 仅在尚未交付增量时切换模型。成功、失败与取消都保留前序用量。 */
  private async generateWithFallback(request: ModelRequest, callbacks?: StreamCallbacks): Promise<ModelOutput> {
    let usage: ModelUsage | undefined;
    let attempts = 0;
    let delivered = false;
    let failure: unknown;
    const stream = callbacks && {
      ...callbacks,
      onText: (text: string) => { delivered = true; callbacks.onText(text); },
      onToolInput: (delta: Parameters<NonNullable<StreamCallbacks['onToolInput']>>[0]) => {
        delivered = true;
        callbacks.onToolInput?.(delta);
      },
    };
    for (const { model, adapter } of this.options.entries) {
      if (request.signal?.aborted) break;
      if (stream && !adapter.stream) continue;
      try {
        const output = await (stream ? adapter.stream!(request, stream) : adapter.generate(request));
        this.account(model, output.usage);
        return { ...output, usage: TokenCount.mergeUsage(usage, output.usage), attempts: attempts + (output.attempts ?? 1) };
      } catch (error) {
        failure = error;
        const known = error instanceof ModelCallError ? error.usage : undefined;
        this.account(model, known);
        usage = TokenCount.mergeUsage(usage, known);
        attempts += error instanceof ModelCallError ? error.attempts ?? 1 : 1;
        if (delivered || error instanceof BudgetExceededError || ModelRouter.isNonRetryable(error)) break;
      }
    }
    if (request.signal?.aborted || failure instanceof CancelledModelCallError) {
      throw new CancelledModelCallError('降级期间取消模型调用', usage, attempts);
    }
    if (failure instanceof ModelCallError) throw ModelCallError.withUsage(failure, usage, attempts);
    if (failure instanceof AttestError && !usage) throw failure;
    const status = (failure as { status?: unknown } | null)?.status;
    const message = failure instanceof Error ? failure.message : 'ModelRouter 所有 entry 均失败（fail-closed）';
    throw new ModelCallError(message, {
      ...(typeof status === 'number' ? { status } : {}), cause: failure, attempts, usage,
      retryable: !delivered && RetryingModel.isRetryable(failure),
    });
  }

  private static isNonRetryable(error: unknown): boolean {
    if (error instanceof ModelCallError) {
      return error.retryable !== true;
    }
    const status = (error as { status?: unknown } | null)?.status;
    if (typeof status !== 'number') return false;
    return status >= 400 && status < 500 && status !== 429 && status !== 408 && status !== 409;
  }

  /** 内部记账：按 pricing 估算并累加某模型成本（least-cost 用）。
   * @param model 模型标识（需与某 entry 的 model 一致才找得到定价，否则记 0）。
   * @param promptTokens 本次调用的输入 token 数。
   * @param completionTokens 本次调用的输出 token 数。
   
   * @returns 无返回值。
   */
  public recordUsage(model: string, promptTokens: number, completionTokens: number): void {
    const entry = this.options.entries.find((entry) => entry.model === model);
    const pricing = entry?.pricing;
    const cost =
      pricing === undefined
        ? 0
        : (promptTokens / 1_000_000) * pricing.inputPer1M +
          (completionTokens / 1_000_000) * pricing.outputPer1M;
    this.spend.set(model, (this.spend.get(model) ?? 0) + cost);
  }

  /**
   * by-role：按 `request.role` 查 `roles` 映射；未映射回退第一个 entry。
   * 映射到不存在的模型时 fail-closed（配置错误不能静默换成别的模型）。
   * @param request 模型请求（读可选 role）。
   * @returns 选中的 entry 下标。
   */
  private selectByRole(request: ModelRequest): number {
    const role = request.role;
    const requested = role === undefined ? undefined : this.options.roles?.[role];
    if (requested === undefined) {
      this.lastSelectionReason = `by-role role=${role ?? 'none'} fallback=${
        ArrayAt.at(this.options.entries, 0).model
      }`;
      return 0;
    }
    const index = this.options.entries.findIndex((entry) => entry.model === requested);
    if (index < 0) {
      // requested 有值即说明 role 有值（requested 只可能来自 roles[role]），无需再兜底 role。
      throw new AttestError(ErrorCode.CONFIG_ERROR, 
        `ModelRouter by-role: role "${String(role)}" 映射到未知模型 "${String(requested)}"（fail-closed）`,
      );
    }
    this.lastSelectionReason = `by-role role=${String(role)} chosen=${requested}`;
    return index;
  }

  /** 选累计成本最低者；无 pricing 则回退轮询。
   * @returns 累计成本最低 entry 的下标（并列取先出现者）。
   */
  private selectLeastCost(): number {
    if (!this.options.entries.some((entry) => entry.pricing !== undefined)) {
      return this.nextRoundRobin();
    }
    let best = 0;
    let bestCost = Infinity;
    for (let i = 0; i < this.options.entries.length; i += 1) {
      const cost = this.spend.get(ArrayAt.at(this.options.entries, i).model) ?? 0;
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
      }
    }
    return best;
  }

  /**
   * by-context（OBS-02）：按请求估算 token 排除装不下的 entry，再取窗口最小者
   * （窗口小通常更便宜/更快）。
   *
   * 2026-12-12 CR P1-4：估算改用 `TokenEstimator`（与全仓记账同一口径，CJK 按字计）。
   * 旧实现 `JSON.stringify(...).length / 4` 把中文请求低估 4 倍 ⇒ `fits` 过滤恒通过，
   * 请求被路由给装不下的模型。
   * @param request 模型请求。
   * @returns 选中的 entry 下标。
   */
  private selectByContext(request: ModelRequest): number {
    const estimated = this.estimator.estimateMessages(request.messages);
    const fits = this.options.entries
      .map((entry, index) => ({ entry, index }))
      .filter(
        ({ entry }) => entry.maxContextTokens === undefined || entry.maxContextTokens >= estimated,
      );
    const pool =
      fits.length > 0 ? fits : this.options.entries.map((entry, index) => ({ entry, index }));
    let best = pool[0]!;
    for (const candidate of pool) {
      const bestLimit = best.entry.maxContextTokens ?? Number.POSITIVE_INFINITY;
      const candidateLimit = candidate.entry.maxContextTokens ?? Number.POSITIVE_INFINITY;
      if (candidateLimit < bestLimit) best = candidate;
    }
    this.lastSelectionReason = `by-context estimated=${String(estimated)} chosen=${best.entry.model}`;
    return best.index;
  }

  /** by-task：含「写/代码」关键词选 entries[0]，含「推理/分析」选 entries[1]，否则轮询。
   * @param request 模型请求（按 taskField 限定取消息文本做匹配）。
   * @returns 匹配到的 entry 下标；两类关键词都不命中时回退轮询。
   */
  private selectByTask(request: ModelRequest): number {
    const messages = this.taskMessages(request);
    const text = messages.map((message) => message.content).join('\n');
    if (BY_TASK_CODE_PATTERN.test(text)) {
      return 0;
    }
    if (BY_TASK_REASON_PATTERN.test(text)) {
      // 2026-11-07 审计 P1-41：单 entry 配置下 `return 1` 会取到 undefined（随后 TypeError）。
      // 这是**配置错误**，必须显式报错而不是靠越界崩掉。
      if (this.options.entries.length < 2) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, 
          `modelRouter by-task 命中「推理」类但只配置了 1 个 entry：请在 entries 里提供第 2 个模型，或改用 single/by-context 策略`,
        );
      }
      return 1;
    }
    return this.nextRoundRobin();
  }

  /** 取供 by-task 匹配的消息（taskField 限定 role，否则全部）。
   * @param request 模型请求。
   * @returns 参与关键词匹配的消息子集。
   */
  private taskMessages(request: ModelRequest): readonly ModelMessage[] {
    if (this.options.taskField === undefined) {
      return request.messages;
    }
    return request.messages.filter((message) => message.role === this.options.taskField);
  }

  /** 轮询取下一个下标并推进游标。
   * @returns 本轮应使用的 entry 下标（对 entries 长度取模）。
   */
  private nextRoundRobin(): number {
    const index = this.cursor % this.options.entries.length;
    this.cursor += 1;
    return index;
  }
}
