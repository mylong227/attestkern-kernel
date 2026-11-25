
/** wire 层 usage（非流式响应体与流式 message_start 同形）。 */
export interface AnthropicUsageWire {
  readonly input_tokens?: number | undefined;
  readonly output_tokens?: number | undefined;
  readonly cache_creation_input_tokens?: number | undefined;
  readonly cache_read_input_tokens?: number | undefined;
}
