import type { ToolIntentKind } from './toolIntentKind.ts';
import type { ToolIntentRisk } from "./toolIntentRisk.ts";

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
