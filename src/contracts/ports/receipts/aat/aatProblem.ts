import type { AatProblemCode } from "./aatProblemCode.ts";

/** 单条复核问题。 */
export interface AatProblem {
  readonly code: AatProblemCode;
  readonly recordId?: string | undefined;
  readonly detail: string;
}
