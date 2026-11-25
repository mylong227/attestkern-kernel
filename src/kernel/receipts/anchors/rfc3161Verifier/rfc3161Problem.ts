import type { Rfc3161ProblemCode } from "./rfc3161ProblemCode.ts";

/** 结构化验证问题（fail-closed 的可机读原因）。 */
export interface Rfc3161Problem {
  /** 问题码（ANCHOR_*）。 */
  readonly code: Rfc3161ProblemCode;
  /** 人类可读细节（带结构名/算法/OID，便于定位伪造点）。 */
  readonly detail: string;
}
