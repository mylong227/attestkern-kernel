import type { ExecutionCertificateProblem } from "./executionCertificateProblem.ts";

/** 证书复核结论。 */
export interface ExecutionCertificateVerdict {
  readonly ok: boolean;
  readonly problems: readonly ExecutionCertificateProblem[];
}
