import type { TOOL_NAMES } from "../toolNames.ts";

/** 工具名联合类型（字面量并集，便于穷举与收窄）。 */
export type ToolName = (typeof TOOL_NAMES)[keyof typeof TOOL_NAMES];
