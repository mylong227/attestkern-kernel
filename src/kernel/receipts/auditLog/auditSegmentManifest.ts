import type { AuditSegment } from './auditSegment.ts';

/** 审计日志分段清单；segments 按 index 递增，最后一段之后是当前活动文件。 */
export interface AuditSegmentManifest {
  readonly version: 1;
  readonly segments: readonly AuditSegment[];
}
