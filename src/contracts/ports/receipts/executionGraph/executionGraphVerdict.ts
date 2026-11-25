import type { ExecutionGraphProblem } from "./executionGraphProblem.ts";

/** 图复核结论。 */
export interface ExecutionGraphVerdict {
  readonly ok: boolean;
  readonly problems: readonly ExecutionGraphProblem[];
}
