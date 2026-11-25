import type { OllamaToolCall } from "./ollamaToolCall.ts";

/** Ollama 非流式响应。 */
export interface OllamaChatResponse {
  readonly message?: {
    readonly content?: string;
    readonly tool_calls?: readonly OllamaToolCall[];
  };
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
  readonly done_reason?: string;
}
