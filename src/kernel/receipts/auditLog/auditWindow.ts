import type { AuditEvent } from '../../../contracts/ports/server/auditEvent.ts';

/** 有界读取窗口。 */
export interface AuditWindow {
  readonly events: AuditEvent[];
  readonly truncated: boolean;
  readonly malformed: number;
  readonly tombstones: number;
  readonly unterminated: boolean;
}
