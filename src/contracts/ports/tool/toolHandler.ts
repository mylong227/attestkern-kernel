import type { ToolCall } from './tool/toolCall.ts';
import type { ToolContext } from './tool/toolContext.ts';
import type { ToolResult } from './tool/toolResult.ts';

/** 工具处理函数。 */
export type ToolHandler = (call: ToolCall, context: ToolContext) => Promise<ToolResult>;
