import type { AuditEventPayload } from './auditRecord/auditEventPayload.ts';
import type { AuditRecord } from './auditRecord.ts';

/**
 * 审计记录器端口（阶段3步骤3.2-b，runtime-core 消费面）：core 只认 append 这一动作，
 * 不 import `AuditRecorder` 实现。实现由 audit-receipts 模块提供、组合根装配注入。
 *
 * 同步语义（ADR-006）：append 必须同步落审计链并返回载荷，不得改 fire-and-forget；
 * 链断裂/字段畸形由实现 fail-closed。
 */
export interface AuditRecorderPort {
  /** 追加一条审计记录（同步落日志 + 广播），返回含 prevHash/hash 的载荷。 */
  append(record: AuditRecord): AuditEventPayload;
}
