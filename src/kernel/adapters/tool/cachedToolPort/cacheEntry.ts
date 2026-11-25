import type { ToolResult } from "../../../../contracts/ports/tool/tool/toolResult.ts";

/** 一条缓存条目（结果 + 记录时的 callId 不复用——命中时重写 callId）。 */
export interface CacheEntry {
  readonly result: ToolResult;
  readonly tick: number;
}
