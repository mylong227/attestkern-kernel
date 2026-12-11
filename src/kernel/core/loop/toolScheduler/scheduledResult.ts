import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';

/** 单个工具的调度结果（保持与输入同序）。 */
export interface ScheduledResult {
  readonly call: ToolCall;
  readonly result: ToolResult;
}
