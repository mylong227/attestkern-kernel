import type { McpToolDecisionObservation } from "./mcpToolObserverPort/mcpToolDecisionObservation.ts";
import type { McpToolExecutionObservation } from "./mcpToolObserverPort/mcpToolExecutionObservation.ts";
export type { McpToolDecisionObservation } from "./mcpToolObserverPort/mcpToolDecisionObservation.ts";
export type { McpToolExecutionObservation } from "./mcpToolObserverPort/mcpToolExecutionObservation.ts";

/**
 * 外部 MCP 客户端工具调用的**裁决/结果观察者**（R4/p03-4）。
 *
 * ## 为什么必须有
 * `auditRecords` 的契约文字是「每次工具门禁裁决写一条 decision」，并未限定「仅 Agent 回合」；
 * 但 MCP serve 的 `tools/call` 走的是 `McpMethodService.execute` → `ToolPort`，既不进会话
 * 事件流（无 `tool_call`/`tool_result`），也不进审计链（无 decision 记录）。外部客户端调
 * `write_file`/`shell` 会真实落盘/执行，而这份「谁在工作区改了什么」在报告里是**空白**——
 * 产品卖点（可审计回执链）上于是有一条侧门。
 *
 * ## 语义
 * - `decision`：`tools/call` 的门禁裁决（每次调用恰一次，**先于执行**）。`unavailable`
 *   表示门禁自身异常（fail-closed 拒绝），与正常 deny 分开，便于面板区分「策略拒绝」与
 *   「门禁坏了」。
 * - `execution`：真实执行后的结果（与 Agent 回合内 `tool_call`+`tool_result` 同构，
 *   含机读字段）。
 *
 * 可选注入：不注入时保持旧行为（零记录），并在装配注释里声明这条缺口。
 */
export interface McpToolObserverPort {
  /** 强制审计在执行前写入失败时必须中止。普通可选观察器不影响执行。 */
  readonly requiresDecisionAudit?: boolean | undefined;
  /**
   * 记录一次门禁裁决（先于执行；拒绝时 `execution` 不会到达）。
   * @param observation 裁决观察。
   * @returns 无返回值（观察者内部失败不得中断工具调用）。
   */
  decision(observation: McpToolDecisionObservation): void;
  /**
   * 记录一次真实执行（工具调用 + 结果）。
   * @param observation 执行观察。
   * @returns 无返回值（观察者内部失败不得中断工具调用）。
   */
  execution(observation: McpToolExecutionObservation): void;
}
