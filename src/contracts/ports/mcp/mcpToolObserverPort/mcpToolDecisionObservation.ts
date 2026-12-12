/** 门禁裁决观察（R4/p03-4）。 */
export interface McpToolDecisionObservation {
  /** 伪会话 id（外部调用不属于任何 Agent 会话；调用方传入 `context.sessionId`）。 */
  readonly sessionId: string;
  /** 调用 id（与结果配对；`mcp-` 前缀）。 */
  readonly callId: string;
  /** 工具名。 */
  readonly toolName: string;
  /** 裁决：放行 / 策略拒绝 / 门禁异常（fail-closed 拒绝）。 */
  readonly decision: 'allow' | 'deny' | 'unavailable';
  /** ISO 时间戳（审计链时序锚）。 */
  readonly at: string;
}