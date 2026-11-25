import type { AuditRecord } from "../auditRecord.ts";

/**
 * `audit` 事件载荷：记录 + 前序哈希 + 本记录哈希。
 *
 * `hash = SHA-256(JCS({ prevHash, record }))`；`prevHash` 为 null 表示链头。
 * 链在 `AuditRecorder.fromRecorder()` 构造时逐条复核，坏链 fail-closed。
 */
export interface AuditEventPayload {
  readonly record: AuditRecord;
  readonly prevHash: string | null;
  readonly hash: string;
}
