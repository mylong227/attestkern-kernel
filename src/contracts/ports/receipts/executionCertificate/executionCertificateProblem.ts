import type { ExecutionCertificateProblemCode } from "./executionCertificateProblemCode.ts";

/** 单条复核问题。 */
export interface ExecutionCertificateProblem {
  readonly code: ExecutionCertificateProblemCode;
  readonly detail: string;
}
