import type { EventPort } from '../../runtime/eventPort.ts';

/**
 * MCP 会话审计观察者工厂的构造选项（阶段3步骤3.4-c3-c）。
 *
 * 组合根据此把 kernel 的会话记录器 / 审计链实现装成 `McpToolObserverPort`；protocols 侧
 * 只认工厂端口，不再感知 `AppendOnlyEventLog` / `SessionRecorder` / `AuditRecorder`。
 */
export interface McpToolObserverFactoryOptions {
  /** 伪会话 id（外部 MCP 调用不属于任何 Agent 会话）。 */
  readonly sessionId: string;
  /** 事件广播端口（写日志后同步广播给订阅方）。 */
  readonly events: EventPort;
  /**
   * 是否写审计链（缺省 true）。
   *
   * `false` 时只落会话事件（`tool_call`/`tool_result`），不产生 decision 记录——
   * 如实不记录，不伪造一条没有裁决的链。
   */
  readonly auditRecords?: boolean | undefined;
}
