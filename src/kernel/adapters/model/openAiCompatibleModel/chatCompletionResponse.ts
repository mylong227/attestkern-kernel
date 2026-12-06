import type { WireToolCall } from "./wireToolCall.ts";

/** wire 层响应类型。 */
export interface ChatCompletionResponse {
  /**
   * 非空 choices（`ModelResponseShape.requireArrayField` 已断言数组非空且元素为对象；
   * 元组类型让下游无需再写「缺失即空成功」的不可达兜底）。
   */
  readonly choices: readonly [
    {
      readonly finish_reason?: string | null;
      readonly message: {
        readonly role: string;
        readonly content?: string | null;
        readonly reasoning_content?: string;
        readonly tool_calls?: readonly WireToolCall[];
      };
    },
    ...{
      readonly finish_reason?: string | null;
      readonly message: {
        readonly role: string;
        readonly content?: string | null;
        readonly reasoning_content?: string;
        readonly tool_calls?: readonly WireToolCall[];
      };
    }[],
  ];
  /** token 用量（#S29）。 */
  readonly usage?: {
    readonly prompt_tokens: number;
    readonly completion_tokens: number;
    readonly total_tokens: number;
    /** OpenAI 系缓存明细（命中量在 cached_tokens）。 */
    readonly prompt_tokens_details?: { readonly cached_tokens?: number };
    /** DeepSeek 系缓存命中量（与 OpenAI 明细二选一，视端点而定）。 */
    readonly prompt_cache_hit_tokens?: number;
  };
}
