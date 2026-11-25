import type { DelegationProblemCode } from "./delegationProblemCode.ts";

/** 单条问题。 */
export interface DelegationProblem {
  readonly code: DelegationProblemCode;
  readonly detail: string;
}
