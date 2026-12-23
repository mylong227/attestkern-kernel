export const TOOL_INTENT_KINDS = [
  'read',
  'write',
  'delete',
  'exec',
  'network',
  'external_tool',
  'memory',
  'state',
  'unknown',
] as const;

/** 意图类别。 */
export type ToolIntentKind = (typeof TOOL_INTENT_KINDS)[number];
