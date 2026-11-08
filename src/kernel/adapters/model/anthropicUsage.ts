import type { ModelUsage } from '../../../contracts/ports/model/model.ts';
import { TokenCount } from '../../util/tokenCount.ts';

/** 流式用量累积状态（字段与 wire 同形）。 */
export interface AnthropicUsageState {
  input_tokens?: number | undefined;
  output_tokens?: number | undefined;
  cache_creation_input_tokens?: number | undefined;
  cache_read_input_tokens?: number | undefined;
  stop_reason?: string | undefined;
  signature?: string | undefined;
}

/** wire 层 usage（非流式响应体与流式 message_start 同形）。 */
export interface AnthropicUsageWire {
  readonly input_tokens?: number | undefined;
  readonly output_tokens?: number | undefined;
  readonly cache_creation_input_tokens?: number | undefined;
  readonly cache_read_input_tokens?: number | undefined;
}

/** 流式事件中的用量字段（只取本模块需要的部分）。 */
export interface AnthropicUsageEvent {
  readonly message?: { readonly usage?: AnthropicUsageWire };
  readonly usage?: AnthropicUsageWire;
}

/**
 * Anthropic 用量合成与累积（2026-10-29 从 `AnthropicModel` 抽出，压体量阈值）。
 *
 * 口径：`promptTokens = input + cache_creation + cache_read`（Anthropic 的 input 不含缓存两段），
 * `cachedPromptTokens` 单列命中量，`cacheCreationPromptTokens` 单列写入量供成本按 1.25× 计价。
 */
export class AnthropicUsage {
  /**
   * 合成为统一用量。
   *
   * 2026-11-08 审计 P0-3：wire 计数字段一律经 `TokenCount.of` 收窄——旧实现的
   * `typeof === 'number'` 放行 `NaN`，一次畸形 usage 就会把成本预算累计值污染成 NaN，
   * 硬熔断从此永不触发（fail-open）。缺字段仍按 0 计入，但只有「三段输入全缺」才返回
   * undefined（保留「端点未上报 usage」与「上报了 0」的区别）。
   * @param raw 原始 usage。
   * @param cached 已解析的缓存命中量（由调用方的 promptCache 读取）。
   * @returns 统一用量；input / cache_creation / cache_read 三字段全缺时为 undefined（不臆造 0）。
   */
  public static toModelUsage(
    raw: AnthropicUsageState | AnthropicUsageWire | undefined,
    cached: number | undefined,
  ): ModelUsage | undefined {
    if (raw === undefined) return undefined;
    // 与旧语义一致：input / cache_read / cache_write 三段输入全缺（或写入量为 0）即「未上报」，
    // 返回 undefined 而不是臆造一份全 0 用量。
    if (
      raw.input_tokens === undefined &&
      cached === undefined &&
      TokenCount.of(raw.cache_creation_input_tokens) === 0
    ) {
      return undefined;
    }
    const input = TokenCount.of(raw.input_tokens);
    const cacheCreate = TokenCount.of(raw.cache_creation_input_tokens);
    const cachedCount = cached === undefined ? 0 : TokenCount.of(cached);
    const promptTokens = input + cacheCreate + cachedCount;
    const completionTokens = TokenCount.of(raw.output_tokens);
    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      ...(cached === undefined ? {} : { cachedPromptTokens: cachedCount }),
      ...(cacheCreate > 0 ? { cacheCreationPromptTokens: cacheCreate } : {}),
    };
  }

  /**
   * 从流式事件累积用量：`message_start` 给 input/cache 三段，`message_delta` 给 output（覆盖写）。
   * @param event 单个流式事件。
   * @param state 跨事件累积状态（原地更新）。
   * @returns 无返回值。
   */
  public static observe(event: AnthropicUsageEvent, state: AnthropicUsageState): void {
    const start = event.message?.usage;
    if (start !== undefined) {
      state.input_tokens = start.input_tokens ?? state.input_tokens;
      state.cache_creation_input_tokens =
        start.cache_creation_input_tokens ?? state.cache_creation_input_tokens;
      state.cache_read_input_tokens =
        start.cache_read_input_tokens ?? state.cache_read_input_tokens;
    }
    const delta = event.usage;
    if (delta !== undefined) {
      state.output_tokens = delta.output_tokens ?? state.output_tokens;
      state.input_tokens = delta.input_tokens ?? state.input_tokens;
    }
  }
}
