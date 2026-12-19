import type { AuditEventSink } from '../../../contracts/ports/receipts/auditRecord/auditEventSink.ts';
import type { AuditRecorderFactoryPort } from '../../../contracts/ports/receipts/auditRecorderFactoryPort.ts';
import type { AuditRecorderPort } from '../../../contracts/ports/receipts/auditRecorderPort.ts';
import { AuditRecorder } from '../auditRecorder.ts';

/**
 * 审计记录器工厂实现（阶段3步骤3.2-b）：把 `AuditRecorder.fromSink` 静态工厂包成可注入端口，
 * 由组合根装配进 AttestRuntime，core 不再直接 import 审计实现。
 *
 * 无状态实例（只委托静态工厂），不持有链状态——链状态仍在每次 fromSink 产出的记录器内，
 * 保证 checkpoint rollback 后按当前 sink 重建，语义与迁移前逐字一致。
 */
export class AuditRecorderFactory implements AuditRecorderFactoryPort {
  /** @returns 按 sink 恢复的审计记录器（结构上满足 AuditRecorderPort）。 */
  public fromSink(sink: AuditEventSink): AuditRecorderPort {
    return AuditRecorder.fromSink(sink);
  }
}
