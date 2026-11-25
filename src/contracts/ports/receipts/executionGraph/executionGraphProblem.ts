import type { ExecutionGraphProblemCode } from "./executionGraphProblemCode.ts";

/** 图复核问题。 */
export interface ExecutionGraphProblem {
  readonly code: ExecutionGraphProblemCode;
  readonly detail: string;
}
