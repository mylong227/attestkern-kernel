import type { ToolCallEntry } from "./toolCallEntry.ts";
import type { ToolResultEntry } from "./toolResultEntry.ts";

/** 一条配对记录：`result === undefined` 即「有调用、无结果」的悬空调用。 */
export interface ToolCallPair {
  /** 调用侧视图。 */
  readonly call: ToolCallEntry;
  /** 首条配对结果（重复结果不在此处）。 */
  readonly result: ToolResultEntry | undefined;
}
