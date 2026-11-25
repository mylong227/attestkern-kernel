import type { DecompositionIssueCode } from "./decompositionIssueCode.ts";

/** 单条问题（码 + 可定位的 id，不拼自然语言文案）。 */
export interface DecompositionIssue {
  /** 机读问题码。 */
  readonly code: DecompositionIssueCode;
  /** 问题主体（步骤 id 或 required key）。 */
  readonly stepId?: string | undefined;
  /** 相关依赖 id（未知/自依赖时填）。 */
  readonly dependencyId?: string | undefined;
}
