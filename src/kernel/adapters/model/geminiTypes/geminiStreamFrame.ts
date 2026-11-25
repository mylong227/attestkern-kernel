import type { GeminiErrorPayload } from "./geminiErrorPayload.ts";
import type { GeminiResponse } from "./geminiResponse.ts";

/** 流式帧：与普通响应同形，另可携带 `error` 负载。 */
export interface GeminiStreamFrame extends GeminiResponse {
  /** 流中错误负载（出现即中断流并抛结构化错误）。 */
  readonly error?: GeminiErrorPayload;
}
