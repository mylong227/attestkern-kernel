import type { ToolIntentKind, ToolIntentRisk } from "../../../contracts/ports/security/toolIntent.ts";

/** 一次工具的意图判定。 */
export interface ToolIntent {
  /** 工具名。 */
  readonly tool: string;
  /** 意图类别。 */
  readonly kind: ToolIntentKind;
  /** 风险级。 */
  readonly risk: ToolIntentRisk;
  /** 判定理由（人类可读，可进审计）。 */
  readonly reasons: readonly string[];
}
