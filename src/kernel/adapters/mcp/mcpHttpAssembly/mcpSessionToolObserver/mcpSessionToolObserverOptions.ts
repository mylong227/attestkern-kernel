import type { EventPort } from "../../../../../contracts/ports/runtime/eventPort.ts";

/** MCP 伪会话观察者的装配选项（R4/p03-4）。 */
export interface McpSessionToolObserverOptions {
  /** 伪会话 id（外部 MCP 调用不属于任何 Agent 会话；缺省 `mcp-serve`）。 */
  readonly sessionId: string;
  /** 事件广播端口（`runtime.events`）：事件写日志后同步广播给订阅方。 */
  readonly events: EventPort;
  /**
   * 是否写审计链（缺省 true，与「一次接入缺省开启执行前审计决策记录」同口径）。
   *
   * `false` 时只落会话事件（`tool_call`/`tool_result`），不产生 decision 记录——
   * 如实不记录，不伪造一条没有裁决的链。
   */
  readonly auditRecords?: boolean | undefined;
}
