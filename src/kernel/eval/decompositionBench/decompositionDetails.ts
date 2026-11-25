import type { DecompositionIssue } from "./decompositionIssue.ts";
import type { DependencyEdge } from "./dependencyEdge.ts";

/** 明细：覆盖/冗余/依赖问题的逐条证据。 */
export interface DecompositionDetails {
  /** 输入是否通过 fail-closed 校验（false 时其余明细为空、score 为 0）。 */
  readonly ok: boolean;
  /** 校验问题（ok 为 true 时为空数组）。 */
  readonly issues: readonly DecompositionIssue[];
  /** 已覆盖的 required key。 */
  readonly coveredKeys: readonly string[];
  /** 未覆盖的 required key。 */
  readonly missingKeys: readonly string[];
  /** 超出 `maxSteps` 的步骤 id（按计划顺序）。 */
  readonly excessStepIds: readonly string[];
  /** 依赖倒置的边（两端都存在，但顺序反了）。 */
  readonly orderViolationEdges: readonly DependencyEdge[];
  /** 依赖端点缺失的边（计划里找不到 `from` 或 `to`）。 */
  readonly unmetEdges: readonly DependencyEdge[];
}
