import type { TOOL_INTENT_RISKS } from '../toolIntent.ts';

/** 意图风险级。 */
export type ToolIntentRisk = (typeof TOOL_INTENT_RISKS)[number];
