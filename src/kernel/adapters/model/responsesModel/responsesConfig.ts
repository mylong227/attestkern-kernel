
/**
 * @beta
 * Responses API 适配器配置。
 */
export interface ResponsesConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /**
   * 起始续接 ID（**已废弃，仅保留 API 兼容**）：2026-10-03 修 D2 后请求体不再回传
   * `previous_response_id`（全量 input 自足；续接锚点与「每步投影完整历史 + 可压缩」
   * 的调用方架构不相容，见 `bodyOf` 说明）。字段保留只为既有构造点不破。
   * @deprecated 不再参与请求构造。
   */
  readonly previousResponseId?: string;
  /** 是否让服务端保存上下文（2026-10-03 修 D2 后默认 **false**；无锚点消费，存储纯属白付费）。 */
  readonly store?: boolean;
  /**
   * 单次请求的**空闲**超时（毫秒，可选）：连续静默超过该值即中止并抛可重试错误。
   * 优先级 本字段 > 环境变量 `ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS` > 库级默认；`<=0` 关闭空闲超时。
   */
  readonly requestTimeoutMs?: number | undefined;
}
