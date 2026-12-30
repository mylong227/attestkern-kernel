import type {
  McpToolDecisionObservation,
  McpToolExecutionObservation,
  McpToolObserverPort,
} from '../../contracts/ports/mcp/mcpToolObserverPort.ts';
import { SessionRecorder } from '../core/sessionRecorder.ts';
import { AuditRecorder } from '../receipts/auditRecorder.ts';
import { log } from '../util/logger.ts';

/**
 * MCP serve 的裁决/结果观察者实现（R4/p03-4，阶段3步骤3.4-c3-c 由 protocols 移入组合根）：
 * 把外部客户端的工具调用接进**会话事件流 + 审计链**，与 Agent 回合内的 `tool_call` /
 * `tool_result` / decision 同构。
 *
 * ## 口径
 * - `decision` ⇒ 审计链 `decision` 记录（字段与 `ToolCallAuditTrail.recordDecision` 对齐：
 *   `failClosed` 区分「门禁拒绝」与「门禁坏了」；外部调用没有 Agent 侧请求摘要，`requestDigest`
 *   如实为空串而不是伪造一个）；
 * - `execution` ⇒ `tool_call` + 配对 `tool_result`，机读字段（`exitCode`/`errorCode`）一并落
 *   payload —— metrics 据此把「命令非零退出」与「工具故障」分开。
 *
 * ## 归属与持久化边界
 * 外部调用不属于任何 Agent 会话，故用伪会话 id（`mcp-serve`）。事件只走
 * `SessionRecorder` 的「写日志 + 广播」通道，**不**写 `StoragePort`：外部调用流不是可 resume
 * 的 Agent 会话，落盘会让它出现在会话列表里并被当成可续跑会话（语义错误）。
 *
 * ## 依赖注入
 * 构造接收已装配的 recorder/audit（`McpToolObserverFactory` 负责 new kernel 实现），本类不再
 * 自己 `new` 任何内核实现——protocols 侧因此只认 `McpToolObserverFactoryPort`。
 */
export class McpSessionToolObserver implements McpToolObserverPort {
  public get requiresDecisionAudit(): boolean {
    return this.audit !== undefined;
  }

  /**
   * @param recorder 事件记录器（伪会话）。
   * @param audit 审计链记录器（`auditRecords:false` 时为 undefined：如实不记录，不伪造链）。
   */
  private constructor(
    private readonly recorder: SessionRecorder,
    private readonly audit: AuditRecorder | undefined,
  ) {}

  /**
   * 从已装配的记录器构造观察者（由 `McpToolObserverFactory` 调用）。
   * @param recorder 事件记录器（伪会话）。
   * @param audit 审计链记录器，未开启审计时 undefined。
   * @returns 可注入 `McpServerOptions.toolObserver` 的观察者。
   */
  public static create(
    recorder: SessionRecorder,
    audit: AuditRecorder | undefined,
  ): McpSessionToolObserver {
    return new McpSessionToolObserver(recorder, audit);
  }

  /**
   * 门禁裁决 → 审计链 decision 记录。
   * @param observation 裁决观察。
   * @returns 无返回值。
   */
  public decision(observation: McpToolDecisionObservation): void {
    if (this.audit === undefined) return;
    this.audit.append({
      kind: 'decision',
      at: observation.at,
      decisionId: `dec:${observation.callId}`,
      toolCallId: observation.callId,
      toolName: observation.toolName,
      // 外部调用的入参不落审计（只留工具名与裁决），故摘要如实为空串。
      requestDigest: '',
      policySnapshotHash: '',
      observationOnly: true,
      result: observation.decision,
      defaultApplied: observation.decision === 'allow' ? 'allow' : 'deny',
      failClosed: observation.decision === 'unavailable',
      evaluatorId: 'mcp-tool-gate',
    });
    log.info('mcp.tool_observer.decision', {
      tool: observation.toolName,
      callId: observation.callId,
      decision: observation.decision,
    });
  }

  /**
   * 真实执行 → `tool_call` + 配对 `tool_result`。
   * @param observation 执行观察。
   * @returns 无返回值。
   */
  public execution(observation: McpToolExecutionObservation): void {
    this.recorder.toolCall(observation.callId, observation.toolName, { ...observation.args });
    this.recorder.toolResult(
      observation.callId,
      observation.ok,
      observation.output,
      observation.error,
      undefined,
      observation.machine,
    );
  }
}
