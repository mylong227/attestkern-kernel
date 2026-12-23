import type { ApprovalPort } from '../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ToolGatePort } from '../../../contracts/ports/runtime/toolGatePort.ts';
import type { SessionRecorder } from '../sessionRecorder.ts';

/** 指令通道检查与工具门禁共享的审批和取消上下文。 */
export interface ToolCapflowDeps {
  /** 审批端口。 */
  readonly approvals: ApprovalPort;
  /** 由启动策略决定是否挂起，门禁与指令通道读取同一值。 */
  readonly approvalSuspend: boolean | undefined;
  /**
   * 统一门禁（审批 + 沙箱 + 计划态）。不传则由 approvals/sandbox 造默认，
   * 但会丢失计划门禁——运行时装配应传入 `runtime.gate`（plan-aware）。
   */
  readonly gate: ToolGatePort | undefined;
  /**
   * 继承指令信道原文（M106，可选）：委托边显式携带的父代指令信道文本——subagent 边 =
   * task（subagentRunner 装配注入）、goal 边 = goal（runGoalTool 注入，M108）、
   * workflow 边 = promptFor 合成文本（workflowRunner 注入，M108；run_plan 经同路径
   * 覆盖）——执行器作为 `inheritedSources` 传给 CFI 评估；根会话恒 undefined（顶层
   * user 永不入洗白源）。
   */
  readonly capflowInheritedTask: string | undefined;
  /** 会话事件记录器（本步的输入投影与输出落盘都经它）。 */
  readonly recorder: SessionRecorder;
  /** 与模型调用共用的回合取消信号。 */
  readonly signal: AbortSignal | undefined;
}
