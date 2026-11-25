import type { TaintProblem } from "./taintProblem.ts";

/** CTA 复核结论。 */
export interface TaintVerdict {
  readonly ok: boolean;
  readonly problems: readonly TaintProblem[];
}
