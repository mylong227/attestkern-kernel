
/** Gemini 用量元数据。 */
export interface GeminiUsageMetadata {
  /** 输入 token 数（含缓存命中部分）。 */
  readonly promptTokenCount?: number;
  /** 命中缓存的输入 token 数。 */
  readonly cachedContentTokenCount?: number;
  /** 输出候选 token 数。 */
  readonly candidatesTokenCount?: number;
  /** 思考 token 数。 */
  readonly thoughtsTokenCount?: number;
  /** 总 token 数。 */
  readonly totalTokenCount?: number;
}
