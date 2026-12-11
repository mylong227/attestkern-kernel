import type { ApprovalDecision } from '../../../contracts/ports/runtime/approval/approvalDecision.ts';
import { AcpEventMapper } from "../acpEventMapper.ts";
import type { AcpAuthIdentity } from "../acpProtocol.ts";
import type { AcpSessionRuntime } from "../agentAcpSession.ts";

/** 一条活跃会话的运行时状态。 */
export interface AcpSessionState {
  /** 会话 id。 */
  readonly id: string;
  /** 工作目录。 */
  readonly cwd: string;
  /** 运行时（真实 Agent 或测试替身）。 */
  readonly runtime: AcpSessionRuntime;
  /** 事件 → ACP 更新映射器。 */
  readonly mapper: AcpEventMapper;
  /** 本轮是否收到过 session/cancel。 */
  cancelRequested: boolean;
  /** 是否有 prompt 回合在跑。 */
  busy: boolean;
  /** 会话标题（首轮 prompt 首行，最多 80 字符）。 */
  title?: string | undefined;
  /** 最近活动时间（ISO 8601）。 */
  updatedAt: string;
  /**
   * 会话级「总是允许 / 总是拒绝」记忆（工具名 → 决策）。
   *
   * ACP 的 `allow_always` / `reject_always` 语义是「本会话内不再问」——此前服务端
   * 把四个选项都当一次性结果，选了「总是允许」下一轮同工具仍然弹窗（审计 #12）。
   * 记忆随会话对象一起销毁（close / 连接断开），不落盘、不跨会话。
   */
  readonly alwaysDecisions: Map<string, ApprovalDecision>;
  /** 认证成功后的身份（logout / 重新 authenticate 时更新）。 */
  identity?: AcpAuthIdentity | undefined;
}
