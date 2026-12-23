import type { AuditChainFieldProblem } from "./auditChainFieldProblem.ts";

/** 链字段完整性结论（R4/p01-4）。 */
export interface AuditChainFieldVerdict {
  /** 全部记录都带完整链字段（可以进入语义复核）。 */
  readonly complete: boolean;
  /** 全部记录都不带任何链字段（旧格式 / 被整体剥除）：不可校验，**不得**读成健康。 */
  readonly legacy: boolean;
  /** 至少一条记录了部分字段（部分剥除/损坏）：读取方必须拒绝。 */
  readonly missing: boolean;
  /** 逐条问题（`complete` 时为空）。 */
  readonly problems: readonly AuditChainFieldProblem[];
}
