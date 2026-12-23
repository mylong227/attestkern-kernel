export const TOOL_INTENT_RISKS = ['low', 'medium', 'high'] as const;

/** 意图风险级。 */
export type ToolIntentRisk = (typeof TOOL_INTENT_RISKS)[number];
