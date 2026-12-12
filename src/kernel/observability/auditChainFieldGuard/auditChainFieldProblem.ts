import type { AuditChainFieldProblemCode } from "./auditChainFieldProblemCode.ts";

/** 一条记录链字段不完整的问题（机读码 + 位置 + 人读细节）。 */
export interface AuditChainFieldProblem {
  /** 机读码（`CHAIN_FIELDS_MISSING` / `CHAIN_FIELDS_ABSENT`）。 */
  readonly code: AuditChainFieldProblemCode;
  /** 1 起的位置（与链序号口径一致）。 */
  readonly position: number;
  /** 人读细节（已脱敏，不含载荷内容）。 */
  readonly detail: string;
}
