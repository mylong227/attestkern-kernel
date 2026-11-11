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

/** 意图类别。 */
export type ToolIntentKind = (typeof TOOL_INTENT_KINDS)[number];

/** 意图风险级。 */
export const TOOL_INTENT_RISKS = ['low', 'medium', 'high'] as const;

/** 意图风险级。 */
export type ToolIntentRisk = (typeof TOOL_INTENT_RISKS)[number];

/** 风险分特征向量（`ToolRiskScorer` 的全部输入）。 */
export interface RiskFeatures {
  /** 工具名（写类判定 + AAT 绑定）。 */
  readonly toolName: string;
  /** 参数键数（0 = 无参数）。 */
  readonly argKeys: number;
  /** 意图类别。 */
  readonly intentKind: ToolIntentKind;
  /** 意图风险级。 */
  readonly intentRisk: ToolIntentRisk;
  /** 是否命中写类工具集合。 */
  readonly mutating: boolean;
}
