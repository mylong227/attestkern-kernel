import type { ToolCall, ToolResult } from "../../../../contracts/ports/tool/tool.ts";

/** 工具调用执行器（StepRunner.runToolCall 的抽象，保持签名稳定）。 */
export type ToolExecutor = (call: ToolCall) => Promise<ToolResult>;
