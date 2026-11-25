
/** 流结束时可用的完成信号（不同协议用不同字段表达）。 */
export interface StreamCompletionSignals {
  /** 是否见到协议级终止标记（OpenAI `[DONE]` / Anthropic `message_stop` / Ollama `done:true`）。 */
  readonly terminal: boolean;
  /** 规范化后的结束原因（`finish_reason` / `stop_reason` / `finishReason`）。 */
  readonly finishReason?: string | undefined;
}
