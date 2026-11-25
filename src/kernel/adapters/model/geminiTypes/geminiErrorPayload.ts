
/** Gemini 错误负载（HTTP 错误体与流中 error 帧同形）。 */
export interface GeminiErrorPayload {
  /** 数字状态码（流中错误帧常带）。 */
  readonly code?: number;
  /** 可读消息。 */
  readonly message?: string;
  /** 字符串状态（如 RESOURCE_EXHAUSTED）。 */
  readonly status?: string;
}
