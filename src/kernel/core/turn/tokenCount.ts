import type { ModelUsage } from '../../../contracts/ports/model/modelUsage.ts';

/**
 * token 计数取值的**唯一**收窄实现（2026-11-08 审计 P0-3）。
 *
 * 为什么必须有它：上游 wire 的 `usage.*` 是**不可信输入**（网关可能回传 `null`、缺字段、
 * 字符串甚至 `NaN`）。此前适配器把 `body.usage.prompt_tokens` 直接赋给 `ModelUsage`，
 * 而 `CostBudget.record` 用 `+=` 累计：任意一次得到 `undefined`/`NaN`，此后
 * `spentUsd` 永远是 `NaN`，硬预算判据 `NaN >= limitUsd` 恒为 false ⇒ **整个成本护栏
 * 静默失效**（fail-open 烧钱）。收窄成一处，适配器与预算计量共用同一口径。
 *
 * 语义：只有「有限且非负的数字」才是有效计数；其余（缺失、null、字符串、NaN、
 * Infinity、负数）一律按 0 计入——**宁可少记，也不让累计值变成 NaN**。
 * 需要区分「未知」与「0 命中」的字段（如 `cachedPromptTokens`）不在本类语义内，
 * 仍由 `PromptCacheUsageReader` 返回 undefined。
 */
export class TokenCount {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 把任意值收窄为非负有限 token 数。
   * @param value wire 层或调用方给出的未知数值。
   * @returns 有限且 `>= 0` 的数字原样返回；其余一律 0。
   */
  public static of(value: unknown): number {
    return TokenCount.isCount(value) ? value : 0;
  }

  /** Sum known usage across continuation/retry attempts, retaining optional cost fields. */
  public static mergeUsage(a: ModelUsage | undefined, b: ModelUsage | undefined): ModelUsage | undefined {
    if (a === undefined) return b;
    if (b === undefined) return a;
    return {
      promptTokens: a.promptTokens + b.promptTokens,
      completionTokens: a.completionTokens + b.completionTokens,
      totalTokens: a.totalTokens + b.totalTokens,
      ...(a.cachedPromptTokens === undefined && b.cachedPromptTokens === undefined ? {} :
        { cachedPromptTokens: (a.cachedPromptTokens ?? 0) + (b.cachedPromptTokens ?? 0) }),
      ...(a.cacheCreationPromptTokens === undefined && b.cacheCreationPromptTokens === undefined ? {} :
        { cacheCreationPromptTokens: (a.cacheCreationPromptTokens ?? 0) + (b.cacheCreationPromptTokens ?? 0) }),
      // 归一字段同样要合入：只写新字段的适配器在重试合并后不得丢缓存写入量。
      ...((a.cacheWritePromptTokens ?? a.cacheCreationPromptTokens) === undefined &&
      (b.cacheWritePromptTokens ?? b.cacheCreationPromptTokens) === undefined
        ? {}
        : { cacheWritePromptTokens: (a.cacheWritePromptTokens ?? a.cacheCreationPromptTokens ?? 0) + (b.cacheWritePromptTokens ?? b.cacheCreationPromptTokens ?? 0) }),
      ...(a.estimated === true || b.estimated === true ? { estimated: true } : {}),
    };
  }

  /**
   * 由 wire 层三计数构造用量；**任一主计数缺失即整条不可用**（返回 undefined）。
   *
   * 2026-12-12 CR P1-3：这是「缺字段不得伪造成 0」的**唯一**实现——OpenAI 兼容与 Responses
   * 两条通路此前各写一份判据，Responses 那份把缺字段收窄成 0，成本账本记 $0、硬预算永不熔断。
   * `total` 缺失时按 prompt+completion 兜底，且不得低于二者之和（端点自报更小属于畸形）。
   * @param prompt 输入 token（wire 原值，不可信）。
   * @param completion 输出 token（wire 原值，不可信）。
   * @param total 总 token（wire 原值，可缺）。
   * @param cachedPromptTokens 提示缓存命中量（未知为 undefined，不臆造 0）。
   * @returns 可用时返回 `ModelUsage`；任一主计数不可计量时为 undefined。
   */
  public static usageOf(
    prompt: unknown,
    completion: unknown,
    total: unknown,
    cachedPromptTokens?: number | undefined,
  ): ModelUsage | undefined {
    if (!TokenCount.isCount(prompt) || !TokenCount.isCount(completion)) {
      return undefined;
    }
    return {
      promptTokens: prompt,
      completionTokens: completion,
      totalTokens: Math.max(TokenCount.of(total), prompt + completion),
      cachedPromptTokens,
    };
  }

  /**
   * 该值是否为可计量的 token 数（有限且非负）。
   *
   * 与 {@link TokenCount.of} 同一判据：调用方据此区分「本来有效」与「被收窄成 0 的畸形值」，
   * 例如 `CostBudget` 需要把畸形字段所属模型记进 `unmeasuredModels` 而不只是悄悄记 0。
   * @param value 待判定的未知数值。
   * @returns 是有限且非负的数字时为 true（并收窄类型为 number）。
   */
  public static isCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }
}
