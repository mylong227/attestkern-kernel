import type { AuditDecisionResult } from "./auditDecisionResult.ts";
import type { ConformalDecisionRecord } from "./conformalDecisionRecord.ts";

/** 执行前决策记录：`StepToolExecutor` 在门禁裁决后、执行前写入。 */
export interface AuditDecisionRecord {
  readonly kind: 'decision';
  readonly at: string;
  /** 决策 ID（同一工具调用的多次裁决共享；当前一调用一决策）。 */
  readonly decisionId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  /** JCS({tool,args,sessionId}) 的 SHA-256。 */
  readonly requestDigest: string;
  /** 本次决策所依据的策略快照哈希。 */
  readonly policySnapshotHash: string;
  /** 外部事件观察器只转录门禁结果，不签发执行授权。 */
  readonly observationOnly?: true | undefined;
  readonly result: AuditDecisionResult;
  readonly defaultApplied: 'allow' | 'deny';
  /** 不可用（unavailable）时是否按 fail-closed 拒绝。 */
  readonly failClosed: boolean;
  readonly evaluatorId: string;
  /** 授权主体（可选；AAT 的 principal）。 */
  readonly principal?: string | undefined;
  /** 单次授权令牌 ID（AAT §6.4；allow 时签发）。 */
  readonly authorizationId?: string | undefined;
  /** 授权有效期（ISO；与令牌一致）。 */
  readonly validUntil?: string | undefined;
  /** 共形放行证据（M47；仅统计放行的调用存在）。 */
  readonly conformal?: ConformalDecisionRecord | undefined;
}
