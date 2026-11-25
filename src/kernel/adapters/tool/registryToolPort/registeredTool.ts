import type { ToolDefinition } from "../../../../contracts/ports/tool/tool.ts";
import type { ToolHandler } from "../../../../contracts/ports/tool/toolHandler.ts";

/** 已注册工具：定义 + 处理函数。 */
export interface RegisteredTool {
  readonly definition: ToolDefinition;
  readonly handler: ToolHandler;
}
