
/** 流式用量累积状态（字段与 wire 同形）。 */
export interface AnthropicUsageState {
  input_tokens?: number | undefined;
  output_tokens?: number | undefined;
  cache_creation_input_tokens?: number | undefined;
  cache_read_input_tokens?: number | undefined;
  stop_reason?: string | undefined;
  signature?: string | undefined;
}
