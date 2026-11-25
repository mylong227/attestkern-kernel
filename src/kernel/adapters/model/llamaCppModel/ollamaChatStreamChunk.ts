import type { OllamaToolCall } from "./ollamaToolCall.ts";

/** Ollama 流式片段（usage 在 done 段以顶层字段返回）。 */
export interface OllamaChatStreamChunk {
  readonly message?: {
    content?: string;
    tool_calls?: readonly OllamaToolCall[];
  };
  readonly done?: boolean;
  readonly done_reason?: string;
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
}
