import type { TaintProblemCode } from "./taintProblemCode.ts";

/** 单条 CTA 复核问题。 */
export interface TaintProblem {
  readonly code: TaintProblemCode;
  readonly detail: string;
}
