import type { DisclosurePackProblemCode } from "./disclosurePackProblemCode.ts";

/** 单条复核问题。 */
export interface DisclosurePackProblem {
  readonly code: DisclosurePackProblemCode;
  readonly detail: string;
}
