import type { McpSseFrame } from "./mcpSseFrame.ts";

/** SSE 写帧回调（宿主的 socket/response 写入器）。 */
export type McpSseWriter = (frame: McpSseFrame) => void;
