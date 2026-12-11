
/** Anthropic 模型配置。 */
export interface AnthropicModelConfig {
  /** API 基址（适配器在其后追加 /v1/messages）。 */
  readonly baseUrl: string;
  /** x-api-key 鉴权头使用的密钥。 */
  readonly apiKey: string;
  /** 模型标识（同时作为端口契约的适配器名）。 */
  readonly model: string;
  /** 单次响应的最大输出 token 数（缺省 4096）。 */
  readonly maxTokens?: number;
  /**
   * 单次请求的**空闲**超时（毫秒，可选）：连续静默超过该值即中止并抛可重试错误。
   * 优先级 本字段 > 环境变量 `ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS` > 库级默认；`<=0` 关闭空闲超时
   * （此时仅在调用方给了 `ModelRequest.signal` 时才开守卫）。语义与 OpenAI 兼容适配器同一口径。
   */
  readonly requestTimeoutMs?: number | undefined;
}
