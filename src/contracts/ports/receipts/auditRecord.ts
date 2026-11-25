export type { AuditApprovalRecord } from "./auditRecord/auditApprovalRecord.ts";
export type { AuditCalibrationSnapshotRecord } from "./auditRecord/auditCalibrationSnapshotRecord.ts";
export type { AuditContextTaintRecord } from "./auditRecord/auditContextTaintRecord.ts";
export type { AuditDecisionRecord } from "./auditRecord/auditDecisionRecord.ts";
export type { AuditDecisionResult } from "./auditRecord/auditDecisionResult.ts";
export type { AuditDelegationRecord } from "./auditRecord/auditDelegationRecord.ts";
export type { AuditEventPayload } from "./auditRecord/auditEventPayload.ts";
export type { AuditEventSink } from "./auditRecord/auditEventSink.ts";
export type { AuditHeartbeatRecord } from "./auditRecord/auditHeartbeatRecord.ts";
export type { AuditPolicySnapshotRecord } from "./auditRecord/auditPolicySnapshotRecord.ts";
export type { AuditRecordKind } from "./auditRecord/auditRecordKind.ts";
export type { AuditTombstoneRecord } from "./auditRecord/auditTombstoneRecord.ts";
export type { ConformalDecisionRecord } from "./auditRecord/conformalDecisionRecord.ts";

import type { AuditPolicySnapshotRecord } from "./auditRecord/auditPolicySnapshotRecord.ts";

import type { AuditCalibrationSnapshotRecord } from "./auditRecord/auditCalibrationSnapshotRecord.ts";

import type { AuditDecisionRecord } from "./auditRecord/auditDecisionRecord.ts";

import type { AuditApprovalRecord } from "./auditRecord/auditApprovalRecord.ts";

import type { AuditDelegationRecord } from "./auditRecord/auditDelegationRecord.ts";

import type { AuditHeartbeatRecord } from "./auditRecord/auditHeartbeatRecord.ts";

import type { AuditContextTaintRecord } from "./auditRecord/auditContextTaintRecord.ts";

import type { AuditTombstoneRecord } from "./auditRecord/auditTombstoneRecord.ts";

/** 审计记录联合。 */
export type AuditRecord =
  | AuditPolicySnapshotRecord
  | AuditDecisionRecord
  | AuditApprovalRecord
  | AuditDelegationRecord
  | AuditHeartbeatRecord
  | AuditTombstoneRecord
  | AuditContextTaintRecord
  | AuditCalibrationSnapshotRecord;
