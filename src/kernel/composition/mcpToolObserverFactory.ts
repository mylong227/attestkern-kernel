import type { McpToolObserverFactoryPort } from '../../contracts/ports/mcp/mcpToolObserverFactoryPort.ts';
import type { McpToolObserverFactoryOptions } from '../../contracts/ports/mcp/mcpToolObserverFactoryPort.ts';
import type { McpToolObserverPort } from '../../contracts/ports/mcp/mcpToolObserverPort.ts';
import { AppendOnlyEventLog } from '../core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../core/sessionRecorder.ts';
import { AuditRecorder } from '../receipts/auditRecorder.ts';
import { McpSessionToolObserver } from './mcpSessionToolObserver.ts';

/**
 * MCP 会话审计观察者工厂实现（阶段3步骤3.4-c3-c）：把 observer 的构造（依赖 kernel 的
 * 事件日志 / 会话记录器 / 审计链实现）从 protocols 移到组合根。
 *
 * 无状态实例（构造不持有跨调用状态），由组合根装配进 AttestRuntime。语义与迁移前逐字一致：
 * `auditRecords:false` 时不建审计链，只落会话事件。
 */
export class McpToolObserverFactory implements McpToolObserverFactoryPort {
  /** @returns 伪会话审计观察者（结构上满足 McpToolObserverPort）。 */
  public create(options: McpToolObserverFactoryOptions): McpToolObserverPort {
    const recorder = new SessionRecorder(
      new AppendOnlyEventLog(),
      options.events,
      options.sessionId,
    );
    const audit =
      options.auditRecords === false ? undefined : AuditRecorder.fromSink(recorder);
    return McpSessionToolObserver.create(recorder, audit);
  }
}
