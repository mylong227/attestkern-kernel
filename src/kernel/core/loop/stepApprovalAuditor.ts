import type { AuditRecorderPort } from '../../../contracts/ports/receipts/auditRecorderPort.ts';
import type { ToolApprovalEvent } from '../../../contracts/ports/runtime/toolGatePort.ts';

/**
 * AAT approval 记录生产者（从 `StepToolExecutor` 抽出，控制类行数预算）。
 *
 * 只做审计投影：审批请求/回答仍由 `ToolGate` 决定；`audit` 未启用时零开销。
 */
export class StepApprovalAuditor {
  /**
   * @param audit 执行前审计记录器（可选）。
   */
  public constructor(private readonly audit: AuditRecorderPort | undefined, private readonly policySnapshotHash?: string) {}

  /**
   * 写一条 approval 记录。
   * @param event 门禁观测事件。
   * @param requestDigest 本次请求摘要。
   * @returns 无返回值。
   */
  public note(event: ToolApprovalEvent, requestDigest: string): void {
    if (this.audit === undefined) return;
    this.audit.append({
      kind: 'approval',
      ...(this.policySnapshotHash && { policySnapshotHash: this.policySnapshotHash }),
      at: new Date().toISOString(),
      approvalId: `ap:${event.callId}`,
      decisionId: `dec:${event.callId}`,
      requestDigest,
      phase: event.phase,
      result:
        event.phase === 'request'
          ? 'pending'
          : event.approved === true
            ? 'approved'
            : 'rejected',
      by: 'policy',
      ...(event.reason !== undefined ? { reason: event.reason } : {}),
    });
  }
}
