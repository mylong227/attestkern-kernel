import type { DelegationProblem } from "./delegationProblem.ts";

/** 复核结论。 */
export interface DelegationVerdict {
  readonly ok: boolean;
  readonly problems: readonly DelegationProblem[];
}
