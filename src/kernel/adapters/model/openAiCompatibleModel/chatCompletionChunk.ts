import type { WireStreamToolCall } from "./wireStreamToolCall.ts";

/** 流式块类型。 */
export interface ChatCompletionChunk {
  readonly choices: readonly {
    readonly finish_reason?: string | null;
    readonly delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: readonly WireStreamToolCall[];
    };
  }[];
}
