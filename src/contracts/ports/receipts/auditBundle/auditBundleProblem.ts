import type { AuditBundleProblemCode } from "./auditBundleProblemCode.ts";

/** 单条问题。 */
export interface AuditBundleProblem {
  readonly code: AuditBundleProblemCode;
  readonly detail: string;
}
