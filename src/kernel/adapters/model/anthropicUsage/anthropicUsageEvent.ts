import type { AnthropicUsageWire } from "./anthropicUsageWire.ts";

/** 流式事件中的用量字段（只取本模块需要的部分）。 */
export interface AnthropicUsageEvent {
  readonly message?: { readonly usage?: AnthropicUsageWire };
  readonly usage?: AnthropicUsageWire;
}
