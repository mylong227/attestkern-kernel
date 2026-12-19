import type { AuditEventSink } from './auditRecord/auditEventSink.ts';
import type { AuditRecorderPort } from './auditRecorderPort.ts';

/**
 * 审计记录器工厂端口（阶段3步骤3.2-b）：core 在会话/回合构造期从 sink 恢复审计链，
 * 不直接 import `AuditRecorder.fromSink` 静态工厂。实现由组合根装配注入（真实 AuditRecorder），
 * 测试可用内存 fake 工厂隔离。
 *
 * 为什么是工厂而非单例：checkpoint rollback 会截断事件日志，审计链必须按当前 sink 重放恢复
 * （`fromSink` 逐条复算 + 断链 fail-closed）；单例会持有陈旧链尾。同步语义见 ADR-006。
 */
export interface AuditRecorderFactoryPort {
  /** 从事件汇恢复审计链并返回记录器；坏链 fail-closed。 */
  fromSink(sink: AuditEventSink): AuditRecorderPort;
}
