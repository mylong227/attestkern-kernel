import { type AnthropicUsageWire } from "../anthropicUsage.ts";

/** 流式事件（最小子集）。 */
export interface AnthropicStreamEvent {
  readonly type: string;
  readonly index?: number;
  readonly delta?: {
    type: string;
    text?: string;
    partial_json?: string;
    thinking?: string;
    signature?: string;
    stop_reason?: string | null;
  };
  readonly content_block?: { type: string; id?: string; name?: string; input?: unknown };
  /** `message_start` 携带首段用量（含缓存两段）。 */
  readonly message?: { readonly usage?: AnthropicUsageWire };
  /** `message_delta` 携带 output 累计量。 */
  readonly usage?: AnthropicUsageWire;
  /** 流中 error 事件负载（2026-10-03 修 D3；出现即中断流并上抛结构化错误）。 */
  readonly error?: { readonly type?: string; readonly message?: string };
}
