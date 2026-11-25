/**
 * 工具意图/风险特征契约（M47 复核重算）。
 *
 * `ToolIntentPolicy` 的判定输入是「工具名 + 参数」；AAT 不保存原始参数（体积/隐私），
 * 但保存**风险分实际使用的特征向量**：意图类别、意图风险级、参数键数、是否写类。
 * 离线复核器据此用同一权重公式重算 `riskScore`，不再只做「记录内算术一致」。
 */

/** 工具意图类别（与 `ToolIntentPolicy.classify` 同口径）。 */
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
export type { RiskFeatures } from "./toolIntent/riskFeatures.ts";
export type { ToolIntentKind } from "./toolIntent/toolIntentKind.ts";
export type { ToolIntentRisk } from "./toolIntent/toolIntentRisk.ts";

/** 意图风险级。 */
export const TOOL_INTENT_RISKS = ['low', 'medium', 'high'] as const;
