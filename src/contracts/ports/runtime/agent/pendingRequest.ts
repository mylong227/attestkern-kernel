/**
 * 挂起请求（R1 一等 interrupt/resume）。
 *
 * 回合因等待外部裁决（审批 / 向人提问 / 沙箱提权）而无法继续时，回合以
 * `outcome:'interrupted'` 收尾并登记全部挂起项；宿主可持久化该结果、跨进程、
 * 任意时刻经 {@link ResumeCommand} 注入结论续跑。
 */
import type { PendingRequestKind } from './pendingRequestKind.ts';
import type { ApprovalSummary } from '../approval/approvalSummary.ts';

/** 一次挂起回合中的单个待裁决项（与 `turn_interrupted` 事件 payload 同构）。 */
export interface PendingRequest {
  /** 可序列化的协议续跑现场，与挂起项一起由 StoragePort 保存。 */
  readonly continuation?: Readonly<Record<string, unknown>> | undefined;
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
  /**
   * 统一审批摘要（SA-02，可选）：副作用维度的独立轴投影，宿主只读展示。
   * 缺省 undefined = 旧挂起现场（历史事件回放时不补造摘要）。
   */
  readonly summary?: ApprovalSummary | undefined;
  /**
   * 挂起有效期（毫秒时刻，SA-02，可选）：逾期后恢复入口拒绝该决定——
   * 审批过期意味着授权语境已不可信，必须作为新动作重新审批。
   */
  readonly expiresAtMs?: number | undefined;
}
