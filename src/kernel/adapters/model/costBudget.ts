import { createHash, randomUUID } from 'node:crypto';
import type { BudgetSnapshot } from '../../../contracts/ports/model/budgetSnapshot.ts';
import type { ModelAttemptRecord } from '../../../contracts/ports/model/modelAttemptRecord.ts';
import type { CostBudgetPort } from '../../../contracts/ports/model/costBudgetPort.ts';
import type { ModelUsage, RoutePrice } from '../../../contracts/ports/model/model.ts';
import { BudgetExceededError } from '../../../contracts/ports/model/model.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { log } from '../../util/api/logging.ts';
import { TokenCount } from '../../core/api/tokens.ts';
import type { ChargeResult } from './chargeResult.ts';
import type { PriceResolution, PriceSource } from './routePricing.ts';
import { DEFAULT_FALLBACK_PRICE, RoutePricing } from './routePricing.ts';

/**
 * @beta
 * 软阈值默认比例（P5）：累计花费达到硬预算的该比例时置位软标记，
 * 供上层「降级」决策（缩检索预算 / 收敛工具使用）而非直接熔断。
 */
export const DEFAULT_SOFT_RATIO = 0.8;

/** 可同时保留的待核对凭据上限，预留每个在途请求可能未正常返回的空间。 */
export const DEFAULT_PENDING_LIMIT = 256;

/** 费用轨迹台账的保留上限（EX-02）：有界队列，超出后丢弃最旧记录。 */
const ATTEMPT_LEDGER_LIMIT = 256;

/**
 * @beta
 * 会话级成本预算计量（#S29 / P5）。
 *
 * 无第三方依赖、进程内、按路由定价累计 token 成本：每次模型调用成功后 `record` 记账，
 * 一旦累计花费越过硬预算即置位熔断（`exceeded`），后续 `ensureWithin` 抛
 * `BudgetExceededError`（fail-closed，阻断下一次模型调用，防止失控烧钱）。
 *
 * P5 增补两点**口径修正**与**可观测性**：
 *  - **缓存折抵**：命中「提示缓存」的 prompt token 按 `cachedInputPer1M` 计价
 *    （缺该项则并入普通输入价，即不打折）。此前命中缓存与未命中同价，
 *    在长会话（前缀稳定、命中率高）会显著高估花费。只对**已上报**的命中量打折，
 *    缺值不臆造、且命中量按 `promptTokens` 截断防御。
 *  - **软阈值信号**：累计花费达 `softRatio × limitUsd` 时置位 `softExceeded`
 *    并回调 `onSoftExceed`，供上层**降级**（缩检索预算 / 收敛工具使用）而非直接熔断。
 *    本类只产出**信号**，不自行改变任何运行时旋钮。
 *
 * 注意：单次调用的 token 数只能事后得知，故超支幅度以「单次调用成本」为上界，
 * 不会无限放大；若要在首调前就严格禁支，请把 `limitUsd` 设为正数且接受一次调用的上界。
 */
export class CostBudget implements CostBudgetPort {
  private reservedUsd: number = 0;
  private inFlight = 0;
  private ordinal = 0;
  private readonly pending = new Map<string, {
    readonly claim: NonNullable<BudgetSnapshot['pendingUsage']>[number];
    readonly provisional: ChargeResult | undefined;
  }>();
  /** 按模型汇总的用量与费用（EX-02）：已核与估算分列，键为计费模型名。 */
  private readonly perModel = new Map<string, {
    promptTokens: number;
    completionTokens: number;
    cachedPromptTokens: number;
    cacheWritePromptTokens: number;
    verifiedCostUsd: number;
    estimatedCostUsd: number;
  }>();
  /** 最近若干次调用的费用轨迹（EX-02，有界，新在尾）。 */
  private readonly ledger: ModelAttemptRecord[] = [];
  /** 生效价目表的内容版本（EX-02，构造期算一次；价目表按只读契约使用）。 */
  private readonly priceVersionValue: string;

  /** Reserve each in-flight request before execution; settle or release on every exit. */
  public async runMetered<T>(
    model: string,
    estimatedPromptTokens: number,
    maxOutputTokens: number | undefined,
    execute: (reservation: number) => Promise<T>,
  ): Promise<T> {
    if (!this.blocking) return await execute(0);
    this.ensureWithin(model);
    const reservation = this.assertEstimatedCost(model, estimatedPromptTokens, maxOutputTokens);
    this.reservedUsd += reservation;
    this.inFlight += 1;
    try {
      return await execute(reservation);
    } finally {
      this.inFlight -= 1;
      this.reservedUsd = Math.max(0, this.reservedUsd - reservation);
    }
  }

  private assertEstimatedCost(
    model: string, promptTokens: number, maxOutputTokens: number | undefined,
  ): number {
    if (!Number.isFinite(promptTokens) || promptTokens < 0 ||
        maxOutputTokens === undefined || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0) {
      this.trackNotDispatched(model);
      throw new BudgetExceededError('硬预算请求需要有限输入估算与明确的正整数输出上限', {
        limitUsd: this.limitUsd, spentUsd: this.spentValue, model,
      });
    }
    const price = this.priceFor(model);
    const highestInputPrice = Math.max(price.inputPer1M, price.cachedInputPer1M ?? 0,
      price.cacheWriteInputPer1M ?? 0);
    const estimatedUsd = (promptTokens * highestInputPrice +
      maxOutputTokens * price.outputPer1M) / 1_000_000;
    if (!Number.isFinite(estimatedUsd) || estimatedUsd > this.remainingUsd) {
      this.trackNotDispatched(model);
      throw new BudgetExceededError('本次请求的预算估算超过剩余额度', {
        limitUsd: this.limitUsd, spentUsd: this.spentValue, model,
      });
    }
    return estimatedUsd;
  }

  /** 累计输入 token 数。 */
  private promptTokens = 0;
  /** 累计输出 token 数。 */
  private completionTokens = 0;
  /** 累计命中缓存的 prompt token 数（P5）。 */
  private cachedTokens = 0;
  /** 累计花费（USD，按路由定价折算）。 */
  private spentValue = 0;
  /** 因缓存折抵少记的花费（USD，P5）。 */
  private savedUsdValue = 0;
  /** 熔断标记：累计花费越限后置 true（不可逆）。 */
  private exceededFlag = false;
  /** 软阈值标记：累计花费越过软阈值后置 true（不可逆）。 */
  private softFlag = false;
  /** 软阈值比例（已归一化到 (0,1]）。 */
  public readonly softRatio: number;
  /**
   * 记账期间**未命中价目表**（按兜底价估算）的模型名，升序去重。
   *
   * 为什么必须记：兜底价与真实单价可差数倍，且方向不定（对 Anthropic 档偏低、对国产廉价档偏高）
   * ⇒ 成本硬预算的熔断点会随之偏移。此前这件事**完全是无声的**：`priceFor` 悄悄返回兜底价，
   * 快照里看不出"这次估算不可信"。现由快照自报（见 {@link BudgetSnapshot.unpricedModels}）。
   */
  private readonly unpricedModelNames = new Set<string>();
  /**
   * 记账期间 **usage 不可计量**（必填计数字段缺失 / null / NaN / 负数）的模型名（2026-11-08
   * 审计 P0-3）。
   *
   * 为什么必须记：本类对每个计数字段做 0 收窄（宁可少记也不能让 `spentValue` 变 NaN），
   * 但「少记」若无声，预算会看起来正常却系统性偏低。故像 `unpricedModels` 一样自报。
   */
  private readonly unmeasuredModelNames = new Set<string>();

  public constructor(
    /** 硬预算上限（USD）。 */
    public readonly limitUsd: number,
    /** 路由定价表：模型名（或其前缀）→ 每百万 token 单价。 */
    private readonly pricing: ReadonlyMap<string, RoutePrice>,
    /** 未命中定价表时的兜底单价。 */
    private readonly fallback: RoutePrice = DEFAULT_FALLBACK_PRICE,
    /** 越硬预算回调（可选）：置位熔断时收到当前快照，供上层上报。 */
    private readonly onExceed?: (snapshot: BudgetSnapshot) => void,
    /** 是否阻断（fail-closed）：true（默认）越限抛错；false 为软预算，仅记账与标记、不阻断调用。 */
    public readonly blocking: boolean = true,
    /** 软阈值比例（相对硬预算，默认 {@link DEFAULT_SOFT_RATIO}）；非法值回落默认。 */
    softRatio: number = DEFAULT_SOFT_RATIO,
    /** 越软阈值回调（可选）：置位软标记时收到当前快照，供上层降级决策。 */
    private readonly onSoftExceed?: (snapshot: BudgetSnapshot) => void,
    private readonly pendingLimit: number = DEFAULT_PENDING_LIMIT,
    private readonly ledgerId: string = randomUUID(),
  ) {
    this.softRatio = CostBudget.normalizeSoftRatio(softRatio);
    this.priceVersionValue = CostBudget.priceVersionOf(pricing, fallback);
  }

  /** 价目表内容版本（EX-02）：规范化序列化后取 SHA-256 前 12 位；改价目或兜底价即换版本。 */
  public get priceVersion(): string {
    return this.priceVersionValue;
  }

  private static priceVersionOf(pricing: ReadonlyMap<string, RoutePrice>, fallback: RoutePrice): string {
    const table: Record<string, RoutePrice> = {};
    for (const key of [...pricing.keys()].sort()) table[key] = pricing.get(key)!;
    return createHash('sha256').update(Jcs.serialize({ fallback, pricing: table }), 'utf8').digest('hex').slice(0, 12);
  }

  /** 取模型定价：精确匹配 → 最长前缀匹配 → 兜底价。
   * @param model 模型标识（允许带版本后缀，前缀匹配取最长命中）。
   * @returns 命中的定价；无任何命中时返回兜底价（保证永不返回 undefined）。
   */
  public priceFor(model: string): RoutePrice {
    return this.priceResolution(model).price;
  }

  /** 定价来源（`exact` / `prefix` / `fallback`）——消费面据此判断"本次估算是否可信"。
   * @param model 模型标识。
   * @returns 命中来源。
   */
  public priceSourceFor(model: string): PriceSource {
    return this.priceResolution(model).source;
  }

  /** 本次记账里按兜底价估算过的模型名（升序去重；空数组 = 全部命中价目表）。
   * @returns 模型名列表。
   */
  public get unpricedModels(): readonly string[] {
    return [...this.unpricedModelNames].sort();
  }

  /** 本次记账里 usage 不可计量的模型名（升序去重；空数组 = 全部字段可计量）。
   * @returns 模型名列表（见 {@link BudgetSnapshot.unmeasuredModels}）。
   */
  public get unmeasuredModels(): readonly string[] {
    return [...this.unmeasuredModelNames].sort();
  }

  /** 定价解析的唯一入口（匹配规则在 `RoutePricing.resolve`，此处只补本实例的价目与兜底价）。
   * @param model 模型标识。
   * @returns 价格、命中的键与来源。
   */
  private priceResolution(model: string): PriceResolution {
    return RoutePricing.resolve(model, this.pricing, this.fallback);
  }

  /** 记录一次模型调用的用量并累计成本（缓存命中按缓存价折抵，P5）；越阈值则置位标记并回调。
   *
   * **fail-closed（2026-11-08 审计 P0-3）**：所有入参计数字段先经 `TokenCount.of` 收窄。
   * 旧实现 `this.promptTokens += usage.promptTokens` 在字段缺失/NaN 时把累计值永久污染成
   * NaN，而 `NaN >= limitUsd` 恒为 false ⇒ 硬预算从此**不再阻断**（fail-open 烧钱）。
   * 畸形字段按 0 累计，并把模型记进 `unmeasuredModels` 自报。
   * @param model 模型标识（用于查定价）。
   * @param usage 本次调用用量（输入/输出 token 数、可选缓存命中量）。
   * @returns 无返回值。
   */
  public record(model: string, usage: ModelUsage): void {
    const result = this.charge(model, usage);
    this.applyCharge(result, 1, model);
    this.trackAttempt({
      attemptId: this.nextAttemptId(), model, priceVersion: this.priceVersionValue,
      outcome: 'completed',
      usageClass: !CostBudget.measured(usage) ? 'unknown' : usage.estimated === true ? 'estimated' : 'reported',
      promptTokens: result.promptTokens, completionTokens: result.completionTokens, costUsd: result.cost,
    });
    this.markThresholds();
  }

  /** 一次物理请求的真实用量直接入账，缺少证明的费用在硬预算下继续保留。
   * @param phase 响应阶段：`response-complete` 已收齐（真实费用待核对）；缺省按已派发未收齐处理。
   */
  public observe(
    model: string, usage: ModelUsage | undefined, upperBound: number,
    phase: 'response-complete' | 'response-incomplete' = 'response-incomplete',
  ): void {
    const priceSource = this.priceSourceFor(model);
    const measured = usage && CostBudget.measured(usage);
    if (measured && (!this.blocking || priceSource !== 'fallback')) {
      this.record(model, usage);
      return;
    }
    if (!measured) this.unmeasuredModelNames.add(model);
    const provisional = usage && this.charge(model, usage);
    if (priceSource === 'fallback') this.unpricedModelNames.add(model);
    const attemptId = this.nextAttemptId();
    if (this.blocking) {
      const reservedUsd = priceSource === 'fallback' || !Number.isFinite(upperBound)
        ? null : Math.max(0, upperBound - (provisional?.cost ?? 0));
      this.pending.set(attemptId, {
        claim: Object.freeze({ attemptId, model, reservedUsd, priceSource, priceVersion: this.priceVersionValue }),
        provisional,
      });
    }
    this.trackAttempt({
      attemptId, model, priceVersion: this.priceVersionValue,
      outcome: phase === 'response-complete' ? 'pending-reconcile' : 'dispatched-incomplete',
      usageClass: !usage ? 'unknown' : measured ? 'reported' : 'estimated',
      promptTokens: provisional?.promptTokens ?? 0, completionTokens: provisional?.completionTokens ?? 0,
      costUsd: provisional?.cost ?? 0,
    });
    if (provisional) {
      this.applyCharge(provisional, 1, model);
      this.markThresholds();
    }
  }

  /** 仅原账本可消费一次。可信宿主负责向实际计费方核对，禁止用估算冲销保留额。 */
  public reconcileUsage(attemptId: string, usage: ModelUsage, billedUsd?: number): boolean {
    const entry = this.pending.get(attemptId);
    if (!entry || !CostBudget.measured(usage)) return false;
    const actual = this.charge(entry.claim.model, usage);
    if (entry.claim.priceSource === 'fallback') {
      if (billedUsd === undefined || !Number.isFinite(billedUsd) || billedUsd < 0) return false;
      actual.cost = billedUsd;
      actual.saved = 0;
    } else if (billedUsd !== undefined) return false;
    // 能取到 entry 就必然还在账本里，单线程同步路径 delete 不可能失败。
    this.pending.delete(attemptId);
    if (entry.provisional) this.applyCharge(entry.provisional, -1, entry.claim.model);
    // 核对后的费用（价目表折算或真实账单）都算已核数字。
    actual.trusted = true;
    this.applyCharge(actual, 1, entry.claim.model);
    const index = this.ledger.findLastIndex(record => record.attemptId === attemptId &&
      (record.outcome === 'pending-reconcile' || record.outcome === 'dispatched-incomplete'));
    if (index >= 0) {
      this.ledger[index] = {
        ...this.ledger[index]!, outcome: 'completed', usageClass: 'reported',
        promptTokens: actual.promptTokens, completionTokens: actual.completionTokens, costUsd: actual.cost,
      };
    }
    if (this.spentValue < this.limitUsd) this.exceededFlag = false;
    if (this.spentValue < this.softLimitUsd) this.softFlag = false;
    this.markThresholds();
    return true;
  }

  private static measured(usage: ModelUsage): boolean {
    const count = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
    const cached = usage.cachedPromptTokens ?? 0;
    const written = usage.cacheWritePromptTokens ?? usage.cacheCreationPromptTokens ?? 0;
    return !usage.estimated && count(usage.promptTokens) && count(usage.completionTokens) &&
      count(cached) && count(written) && cached + written <= usage.promptTokens &&
      count(usage.totalTokens) && usage.totalTokens >= usage.promptTokens + usage.completionTokens;
  }

  private charge(model: string, usage: ModelUsage): ChargeResult {
    const promptTokens = TokenCount.of(usage.promptTokens);
    const completionTokens = TokenCount.of(usage.completionTokens);
    const cacheWrite = usage.cacheWritePromptTokens ?? usage.cacheCreationPromptTokens;
    if (
      !TokenCount.isCount(usage.promptTokens) ||
      !TokenCount.isCount(usage.completionTokens) ||
      (usage.cachedPromptTokens !== undefined && !TokenCount.isCount(usage.cachedPromptTokens)) ||
      (cacheWrite !== undefined && !TokenCount.isCount(cacheWrite))
    ) {
      this.unmeasuredModelNames.add(model);
      log.warn('budget.usage.unmeasured', {
        model,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      });
    }
    const resolution = this.priceResolution(model);
    const price = resolution.price;
    if (resolution.source === 'fallback') {
      this.unpricedModelNames.add(model);
    }
    const cached = CostBudget.clampCached(usage.cachedPromptTokens, promptTokens);
    const cacheCreate = CostBudget.clampCached(cacheWrite, promptTokens - cached);
    const uncached = promptTokens - cached - cacheCreate;
    const cachedUnit = price.cachedInputPer1M ?? price.inputPer1M;
    const cacheWriteUnit = price.cacheWriteInputPer1M ?? price.inputPer1M;
    const outputCost = (completionTokens / 1_000_000) * price.outputPer1M;
    const cost =
      (uncached / 1_000_000) * price.inputPer1M +
      (cached / 1_000_000) * cachedUnit +
      (cacheCreate / 1_000_000) * cacheWriteUnit +
      outputCost;
    // 无缓存时的等价成本：仅用于量化「缓存省了多少」，不参与花费累计。
    const noCacheCost = (promptTokens / 1_000_000) * price.inputPer1M + outputCost;
    return {
      promptTokens, completionTokens, cached, cacheWrite: cacheCreate, cost,
      saved: Math.max(0, noCacheCost - cost),
      // 端点回传可计量用量且命中价目表才可作已核数字；估算用量与兜底单价只能算估算。
      trusted: usage.estimated !== true && resolution.source !== 'fallback' && CostBudget.measured(usage),
    };
  }

  private applyCharge(entry: ChargeResult, sign: 1 | -1, model: string): void {
    this.promptTokens += sign * entry.promptTokens;
    this.completionTokens += sign * entry.completionTokens;
    this.cachedTokens += sign * entry.cached;
    this.savedUsdValue = Math.max(0, this.savedUsdValue + sign * entry.saved);
    this.spentValue = Math.max(0, this.spentValue + sign * entry.cost);
    const summary = this.perModel.get(model) ?? {
      promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0, cacheWritePromptTokens: 0,
      verifiedCostUsd: 0, estimatedCostUsd: 0,
    };
    summary.promptTokens = Math.max(0, summary.promptTokens + sign * entry.promptTokens);
    summary.completionTokens = Math.max(0, summary.completionTokens + sign * entry.completionTokens);
    summary.cachedPromptTokens = Math.max(0, summary.cachedPromptTokens + sign * entry.cached);
    summary.cacheWritePromptTokens = Math.max(0, summary.cacheWritePromptTokens + sign * entry.cacheWrite);
    if (entry.trusted) {
      summary.verifiedCostUsd = Math.max(0, summary.verifiedCostUsd + sign * entry.cost);
    } else {
      summary.estimatedCostUsd = Math.max(0, summary.estimatedCostUsd + sign * entry.cost);
    }
    const settled = Object.values(summary).every(value => value === 0);
    if (settled) this.perModel.delete(model); else this.perModel.set(model, summary);
  }

  /** 账本内下一次尝试的标识（同一账本内唯一，与待核对凭据同源）。 */
  private nextAttemptId(): string {
    return `${this.ledgerId}:${++this.ordinal}`;
  }

  /** 追加一条费用轨迹；超出上限丢弃最旧（有界队列）。 */
  private trackAttempt(record: ModelAttemptRecord): void {
    this.ledger.push(Object.freeze(record));
    if (this.ledger.length > ATTEMPT_LEDGER_LIMIT) {
      this.ledger.splice(0, this.ledger.length - ATTEMPT_LEDGER_LIMIT);
    }
  }

  /** 校验未通过、请求未发出：记一条 not-dispatched 轨迹后原样抛错。 */
  private trackNotDispatched(model: string): void {
    this.trackAttempt({
      attemptId: this.nextAttemptId(), model, priceVersion: this.priceVersionValue,
      outcome: 'not-dispatched', usageClass: 'unknown',
      promptTokens: 0, completionTokens: 0, costUsd: 0,
    });
  }

  /** 预算内断言（fail-closed）：已熔断且为阻断模式时抛错，阻断下一次模型调用；软预算（blocking=false）则为空操作。
   * @param model 即将调用的模型标识（写入错误消息便于定位）。
   * @returns 无返回值。
   */
  public ensureWithin(model: string): void {
    if (this.blocking && (this.pending.size + this.inFlight >= this.pendingLimit ||
        this.pendingReserve() === null)) {
      this.trackNotDispatched(model);
      throw new BudgetExceededError('模型费用待核对或预算凭据已满，阻止新派发', {
        limitUsd: this.limitUsd, spentUsd: this.spentValue, model,
      });
    }
    if (!this.blocking || !this.exceededFlag) {
      return;
    }
    this.trackNotDispatched(model);
    throw new BudgetExceededError(
      `成本硬预算已耗尽（\$${String(this.spentValue.toFixed(4))} / \$${String(this.limitUsd.toFixed(4))}），阻断模型调用「${String(model)}」`,
      { limitUsd: this.limitUsd, spentUsd: this.spentValue, model },
    );
  }

  /** 是否已越过硬预算。
   * @returns 熔断标记（置位后不可逆）。
   */
  public get exceeded(): boolean {
    return this.exceededFlag;
  }

  /** 是否已越过软阈值（P5）。
   * @returns 软标记（置位后不可逆）。
   */
  public get softExceeded(): boolean {
    return this.softFlag;
  }

  /** 是否建议降级（P5）。
   * @returns 已越软阈值且尚未硬熔断时为 true。
   */
  public get degradeSuggested(): boolean {
    return this.softFlag && !this.exceededFlag;
  }

  /** 软阈值金额（P5）。
   * @returns `softRatio × limitUsd`（USD）。
   */
  public get softLimitUsd(): number {
    return this.softRatio * this.limitUsd;
  }

  /** 累计花费。
   * @returns 已花费金额（USD）。
   */
  public get spentUsd(): number {
    return this.spentValue;
  }

  /** 因缓存折抵少记的花费（P5）。
   * @returns 省下的金额（USD）。
   */
  public get savedUsd(): number {
    return this.savedUsdValue;
  }

  /** 累计输入 token 数。
   * @returns 所有已记账调用的输入 token 总和。
   */
  public get totalPromptTokens(): number {
    return this.promptTokens;
  }

  /** 累计输出 token 数。
   * @returns 所有已记账调用的输出 token 总和。
   */
  public get totalCompletionTokens(): number {
    return this.completionTokens;
  }

  /** 累计命中缓存的 prompt token 数（P5）。
   * @returns 已上报缓存命中量的调用之命中 token 总和。
   */
  public get cachedPromptTokens(): number {
    return this.cachedTokens;
  }

  /** 剩余额度。
   * @returns limit - spent，下限 0（越限后不为负）。
   */
  public get remainingUsd(): number {
    return Math.max(0, this.limitUsd - this.spentValue - this.reservedUsd - (this.pendingReserve() ?? this.limitUsd));
  }

  private pendingReserve(): number | null {
    let reserve = 0;
    for (const { claim } of this.pending.values()) {
      if (claim.reservedUsd === null) return null;
      reserve += claim.reservedUsd;
    }
    return reserve;
  }

  /** 当前预算快照。
   * @returns 限额/已花/剩余/token 累计/缓存折抵/软硬阈值标记的完整快照（供工具与事件上报）。
   */
  public snapshot(): BudgetSnapshot {
    return {
      limitUsd: this.limitUsd,
      spentUsd: this.spentValue,
      remainingUsd: this.remainingUsd,
      totalPromptTokens: this.promptTokens,
      totalCompletionTokens: this.completionTokens,
      cachedPromptTokens: this.cachedTokens,
      savedUsd: this.savedUsdValue,
      softLimitUsd: this.softLimitUsd,
      softExceeded: this.softFlag,
      exceeded: this.exceededFlag,
      degradeSuggested: this.degradeSuggested,
      unpricedModels: this.unpricedModels,
      // 2026-11-08 审计 P0-3：畸形 usage 已被 0 收窄，快照必须自报「这些模型少记了」，
      // 且所有数值字段都保证有限（JSON 里不会出现 null/NaN）。
      unmeasuredModels: this.unmeasuredModels,
      priceVersion: this.priceVersionValue,
      usageByModel: [...this.perModel.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([model, summary]) => Object.freeze({ model, ...summary })),
      attempts: [...this.ledger],
      ...(this.pending.size ? { pendingUsage: [...this.pending.values()].map(entry => entry.claim) } : {}),
    };
  }

  /** 阈值检查：先软后硬，各自只触发一次回调（标记不可逆）。
   * @returns 无返回值。
   */
  private markThresholds(): void {
    const softLimit = this.softLimitUsd;
    if (!this.softFlag && softLimit > 0 && this.spentValue >= softLimit) {
      this.softFlag = true;
      this.onSoftExceed?.(this.snapshot());
    }
    // 硬阈值同样只触发一次（2026-11-11 审计 P3）：'warn'（非阻断）模式下 ensureWithin
    // 不再短路 record()，若只判断 `spent >= limit`，越过预算后的**每次**模型调用都会再
    // 回调一次 ⇒ 每个调用一条 budget.exceeded 日志/事件（告警风暴），与「各自只触发一次」矛盾。
    if (!this.exceededFlag && this.spentValue >= this.limitUsd) {
      this.exceededFlag = true;
      this.onExceed?.(this.snapshot());
    }
  }

  /** 归一化软阈值比例到 (0,1]；非法值（NaN / ≤0 / >1）回落默认。
   * @param ratio 待归一化的比例。
   * @returns 合法比例。
   */
  private static normalizeSoftRatio(ratio: number): number {
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
      return DEFAULT_SOFT_RATIO;
    }
    return ratio;
  }

  /** 把已上报的缓存命中量收窄到 [0, promptTokens]（防端点上报越界值破坏计价）。
   * @param cached 端点上报的缓存命中 token 数（未上报为 undefined）。
   * @param promptTokens 本次调用的输入 token 总数（已由 `TokenCount.of` 收窄）。
   * @returns 合法的缓存命中 token 数（未上报 / 非法一律记 0，即不打折）。
   *
   * 2026-11-08 审计 P0-3：非法值判定同样收口到 `TokenCount`（不再自写 `Number.isFinite`），
   * 避免「一份收窄逻辑、两处判据」再次漂移。
   */
  private static clampCached(cached: number | undefined, promptTokens: number): number {
    return cached === undefined ? 0 : Math.min(TokenCount.of(cached), promptTokens);
  }
}

// `BudgetSnapshot` / `CostBudgetPort` 契约已外迁至 ports 层，此处仅再导出以维持公共 API 面零改动。
export type { BudgetSnapshot } from '../../../contracts/ports/model/budgetSnapshot.ts';
export type { CostBudgetPort } from '../../../contracts/ports/model/costBudgetPort.ts';
