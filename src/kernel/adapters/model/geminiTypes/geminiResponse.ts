import type { GeminiCandidate } from "./geminiCandidate.ts";
import type { GeminiPromptFeedback } from "./geminiPromptFeedback.ts";
import type { GeminiUsageMetadata } from "./geminiUsageMetadata.ts";

/** Gemini 非流式响应（最小子集）。 */
export interface GeminiResponse {
  /** 候选回答。 */
  readonly candidates?: readonly GeminiCandidate[];
  /** token 用量。 */
  readonly usageMetadata?: GeminiUsageMetadata;
  /** 提示级反馈（安全拦截时给 blockReason，可能没有 candidate）。 */
  readonly promptFeedback?: GeminiPromptFeedback;
}
