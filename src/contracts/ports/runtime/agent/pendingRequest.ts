/**
 * 挂起请求（R1 一等 interrupt/resume）。
 *
 * 回合因等待外部裁决（审批 / 向人提问 / 沙箱提权）而无法继续时，回合以
 * `outcome:'interrupted'` 收尾并登记全部挂起项；宿主可持久化该结果、跨进程、
 * 任意时刻经 {@link ResumeCommand} 注入结论续跑。契约见 history/PLAN-2026-12-A.md §R1。
 */

/** 挂起请求类别：审批门禁 / 向人提问 / 沙箱提权升级。 */
export const PENDING_REQUEST_KINDS = ['approval', 'question', 'escalation'] as const;

export type PendingRequestKind = (typeof PENDING_REQUEST_KINDS)[number];

/** 一次挂起回合中的单个待裁决项（与 `turn_interrupted` 事件 payload 同构）。 */
export interface PendingRequest {
  /** 请求 id：审批路径取 `ApprovalRequest.callId`（缺此回退工具调用 id），提问取问题组 id。 */
  readonly requestId: string;
  /** 挂起来源类别。 */
  readonly kind: PendingRequestKind;
  /** 发起挂起的工具名（提问为 `ask_user` 类）。 */
  readonly toolName: string;
  /** 展示用目标摘要（审批目标 / 问题 header）。 */
  readonly target: string;
  /**
   * 挂起时工具入参的 SHA-256 摘要（hex）：恢复时校验「会话状态未漂移」——
   * resume 命令针对的必须是同一份挂起现场。
   */
  readonly payloadDigest: string;
  /** 挂起发生时刻（毫秒）。 */
  readonly createdAtMs: number;
  /**
   * 防伪造恢复令牌：挂起事件里下发，resume 命令必须原样带回。
   * 由挂起方生成（绑定会话 + 请求），恢复入口校验不符即拒绝（复用回执 fencing 思路）。
   */
  readonly resumeToken: string;
}

/** 恢复动作：放行 / 拒绝 / 以新参数重试。 */
export const RESUME_ACTIONS = ['approve', 'deny', 'override'] as const;

export type ResumeAction = (typeof RESUME_ACTIONS)[number];

/** 宿主注入的一条恢复命令。 */
export interface ResumeCommand {
  /** 目标挂起请求 id。 */
  readonly requestId: string;
  /** 恢复动作。 */
  readonly action: ResumeAction;
  /**
   * `action:'override'` 时必填：以这组参数构造**新工具调用**走完整门禁链执行
   * （原调用按 deny 落账，不留旁路）；其余动作必须缺省。
   */
  readonly overrideArgs?: Readonly<Record<string, unknown>> | undefined;
  /** 挂起事件下发的令牌（原样带回；不符即拒绝恢复）。 */
  readonly resumeToken: string;
}
