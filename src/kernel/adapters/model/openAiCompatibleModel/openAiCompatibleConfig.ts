
/** OpenAI 兼容模型适配器配置。 */
export interface OpenAiCompatibleConfig {
  /** 兼容端点根地址（适配器在其后追加 /chat/completions）。 */
  readonly baseUrl: string;
  /** Bearer 鉴权用的 API 密钥。 */
  readonly apiKey: string;
  /** 模型标识（同时作为端口契约的适配器名）。 */
  readonly model: string;
  /**
   * 单次请求的**空闲**超时（毫秒，可选）：连续静默超过该值即中止并抛可重试错误。
   * 优先级 本字段 > 环境变量 `ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS` > `DEFAULT_REQUEST_TIMEOUT_MS`；
   * `<=0` 关闭空闲超时（仅保留调用方 `ModelRequest.signal` 的取消能力）。
   */
  readonly requestTimeoutMs?: number | undefined;
}
