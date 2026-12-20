import type { McpToolObserverFactoryOptions } from './mcpToolObserverFactoryPort/mcpToolObserverFactoryOptions.ts';
import type { McpToolObserverPort } from './mcpToolObserverPort.ts';
export type { McpToolObserverFactoryOptions } from './mcpToolObserverFactoryPort/mcpToolObserverFactoryOptions.ts';

/**
 * MCP 会话审计观察者工厂端口（阶段3步骤3.4-c3-c）。
 *
 * `McpHttpAssembly` 在缺省路径需要把外部工具调用接进会话事件流 + 审计链，但构造观察者
 * 依赖 kernel 的 `AppendOnlyEventLog` / `SessionRecorder` / `AuditRecorder` 实现。本端口把
 * 这条构造边收到组合根：协议层只认端口，组合根装配真实工厂；测试可注入 fake 隔离。
 *
 * 同步 / 断链 fail-closed 语义见 ADR-006；观察者内部失败不中断工具调用（旁路语义）。
 */
export interface McpToolObserverFactoryPort {
  /** 按选项构造一个伪会话审计观察者。 */
  create(options: McpToolObserverFactoryOptions): McpToolObserverPort;
}
