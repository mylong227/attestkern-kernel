import { type AnthropicUsageWire } from "../anthropicUsage.ts";
import type { TextBlock } from "./textBlock.ts";
import type { ThinkingBlock } from "./thinkingBlock.ts";
import type { ToolUseBlock } from "./toolUseBlock.ts";

/** Anthropic 响应类型。 */
export interface AnthropicResponse {
  readonly content: readonly (TextBlock | ToolUseBlock | ThinkingBlock)[];
  /** 结束原因（`max_tokens` = 输出被截断；LR-01）。 */
  readonly stop_reason?: string | null;
  /** token 用量（#S29；`input_tokens` 不含缓存两段，见 usageOf 的口径说明）。 */
  readonly usage?: AnthropicUsageWire;
}
