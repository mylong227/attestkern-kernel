import type { SessionEvent } from '../event/sessionEvent.ts';
import type { VerificationState } from '../completionGate/verificationState.ts';
import type { VerificationSummary } from '../completionGate/verificationSummary.ts';
import type { ReviewSummary } from '../completionGate/reviewSummary.ts';
import type { PendingRequest } from './pendingRequest.ts';

/** Agent 单次任务的运行结果。 */
export interface AgentResult {
  /** 会话 ID（跨迭代/续跑复用同一会话）。 */
  readonly sessionId: string;
  /** 末轮模型产出文本。 */
  readonly finalText?: string | undefined;
  /** 执行的步数。 */
  readonly steps: number;
  /** 本次会话产生的全部事件（含工具调用、模型消息等）。 */
  readonly events: readonly SessionEvent[];
  /**
   * 是否因**步数耗尽**而收尾（未自然收敛）。缺省 undefined ＝ 未上报。
   * 子代理被截断时不得以 `ok:true` 上报父级（否则父级把兜底摘要读成完成）。
   */
  readonly truncated?: boolean | undefined;
  /**
   * 是否因**失控熔断**而中断（与 truncated 同属「没做完」）。
   * 用户取消 / 超时**不**走本字段：回合以 `CancelledError` 拒绝（不产出 AgentResult），
   * 宿主需 try/catch 区分「用户停止」与「内核故障」。
   */
  readonly aborted?: boolean | undefined;
  /**
   * 本回合的**验证状态**（G3-V2，2026-10-03）：`not-run` / `failed` / `unverified`。
   *
   * 存在理由：完成闸门每回合至多跑一次，模型二次宣告完成会被放行；若不给这个字段，
   * 上层只能把"放行"读成"验证通过"。**`'unverified'` 不得读成通过**——它表示本回合以
   * "未核验通过"收尾（语义见 `ports/runtime/completionGate/verificationState.ts`）。
   */
  readonly verificationState?: VerificationState | undefined;
  /** 最新受控检查的局部证据，不能替代保存、审查、取消与最终交付判定。 */
  readonly verification?: VerificationSummary;
  /** 审查范围与结果。旧归档可能缺失。 */
  readonly review?: ReviewSummary;
  /** 本回合累计模型 token 用量（模型未上报 usage 时为 0/缺省）。 */
  readonly usageTokens?: number | undefined;
  /**
   * 本回合事件是否**成功落盘**（2026-11-07 审计 P1-19）。
   *
   * 持久化链路是 fail-soft（磁盘故障不能掩盖模型/工具的原始异常），但此前结果里没有任何
   * 落盘状态信号：磁盘持续失败时用户零感知、重启后历史凭空消失。缺省 undefined ＝ 未上报。
   */
  readonly persisted?: boolean | undefined;
  /** 落盘失败原因（`persisted:false` 时给出可行动信息）。 */
  readonly persistenceError?: string | undefined;
  /** 会话已提交，但可选的自动证书未能签发。 */
  readonly certificateError?: string;
  /** 仅在自动签证通过本地信任核验并完成持久化后标记。 */
  readonly certificateIssued?: true;
  /**
   * 本回合是否以**挂起**收尾（R1 一等 interrupt/resume）：等待审批/提问/提权等外部裁决
   * 而暂停，不是「没做完」也不算失败。缺省 undefined/false ＝ 非挂起（兼容既有实现）。
   * 宿主应把 `pendingRequests` 持久化，经 `resumeSuspended(sessionId, commands)` 注入结论续跑。
   */
  readonly interrupted?: boolean | undefined;
  /** 挂起时的待裁决项（`interrupted:true` 时非空；其余情形缺省 undefined）。 */
  readonly pendingRequests?: readonly PendingRequest[] | undefined;
  /** 已派发但未收到可信终态的副作用。底层执行器确认之前不可重发。 */
  readonly pendingEffects?: readonly { readonly tool: string; readonly callId: string; readonly digest: string }[];
  /**
   * 回合**结构化停止原因**（评测回执/运维诊断的机读读面）：`converged`（模型产出结论）/
   * `max_steps` / `token_budget` / `usd_budget`（全局 USD 预算熔断）/ `cost_envelope` /
   * `loop_guard` / `empty_stall` / `approval_suspended`。挂起/取消仍以 `interrupted` /
   * `CancelledError` 为主信号，本字段是冗余读面——评测侧不再解析系统文本即可归因
   * 「agent-stopped」。`token_budget` 与 `usd_budget` 刻意分开（处置方向不同）。
   * 缺省 undefined ＝ 未上报（兼容既有实现与测试）。
   */
  readonly stopReason?: string | undefined;
}
