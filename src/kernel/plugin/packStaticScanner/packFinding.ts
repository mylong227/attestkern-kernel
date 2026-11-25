import type { FindingSeverity } from "./findingSeverity.ts";
import type { PackCapability } from "./packCapability.ts";

/** 一条发现。 */
export interface PackFinding {
  /** 能力名。 */
  readonly capability: PackCapability;
  /** 严重级。 */
  readonly severity: FindingSeverity;
  /** 命中文件（包内相对路径）。 */
  readonly file: string;
  /** 行号（1 基；词法扫描的近似定位，够用于 code review）。 */
  readonly line: number;
  /** 可读理由（进市场详情页与审计）。 */
  readonly reason: string;
  /** 命中的代码片段（截断，便于一眼确认）。 */
  readonly snippet: string;
}
