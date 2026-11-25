import type { TOOL_ERROR_CODES } from '../toolResult.ts';

/** 工具失败的机读分类（`ok:false` 时使用；由值表推导）。 */
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];
