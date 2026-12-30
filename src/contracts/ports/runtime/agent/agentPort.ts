import type { FileAttachment, ImageContent } from '../../model/model.ts';
import type { SessionEvent } from '../event/sessionEvent.ts';
import type { AgentCancelReason } from "./agentPort/agentCancelReason.ts";
import type { AgentResult } from './agentResult.ts';
import type { ResumeCommand } from './resumeCommand.ts';
export type { AgentCancelReason } from "./agentPort/agentCancelReason.ts";

/**
 * Agent 主循环端口：建会话 → 记录输入 → 跑回合 → 持久化，对外暴露任务执行能力。
 * 由 {@link Agent}（core）实现；adapters / autonomy / 协议桥仅依赖本端口，不感知 core 具体实现，
 * 从而切断 adapters→core 的反向依赖（P1 分层解耦）。
 */
export interface AgentPort {
  /**
   * 执行一次任务（新会话）。
   * @param prompt 用户输入。
   * @param images 可选：随首条用户消息送入模型的图片。
   * @param files 可选：随首条用户消息送入模型的文件。
   * @param sessionId 可选：显式绑定会话 id（事件流 / 归档 / 取消令牌都指向它；
   *   协议桥用它让「ACP/A2A 会话 = Agent 会话」一一对应）。缺省由实现新建。
   * @returns 任务运行结果。
   */
  runTask(
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
    sessionId?: string,
  ): Promise<AgentResult>;

  /**
   * 续跑历史会话：加载原会话历史事件后继续（同一 sessionId）。
   * @param sessionId 目标会话 ID。
   * @param prompt 续跑提示。
   * @param images 可选图片。
   * @param files 可选文件。
   * @returns 任务运行结果。
   */
  resume(
    sessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult>;

  /**
   * 恢复挂起回合（R1 一等 interrupt/resume）：按命令注入结论并继续同一回合。
   *
   * 宿主从 `runTask`/`resume` 结果读到 `interrupted:true + pendingRequests` 后，
   * 持久化该结果（跨进程恢复要求持久 StoragePort），任意时刻调本方法注入裁决：
   * `approve` 放行 / `deny` 拒绝 / `override` 以新参数重试。伪造、漂移或不完整
   * 命令 fail-closed 抛 `RESUME_INVALID`；恢复入口校验通过后由内核确定性落账
   * （deny 补失败结果、approve/override 以新 callId 重构造 tool_call 走完整门禁链），
   * 并落 `turn_resumed` 审计锚。
   * @param sessionId 挂起会话 ID。
   * @param commands 恢复命令列表（对最近 `turn_interrupted` 的挂起项逐条注入）。
   * @returns 续跑后的会话结果（再次挂起时结果同样带 pendingRequests）。
   */
  resumeSuspended(
    sessionId: string,
    commands: readonly ResumeCommand[],
  ): Promise<AgentResult>;

  /**
   * 分叉会话：复制历史事件到新 sessionId，独立演进不影响原会话。
   * @param sourceSessionId 源会话 ID。
   * @param prompt 推进提示。
   * @param images 可选图片。
   * @param files 可选文件。
   * @returns 任务运行结果。
   */
  fork(
    sourceSessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult>;

  /**
   * 回放会话：加载并广播全部历史事件。
   * @param sessionId 目标会话。
   * @returns 全部历史事件。
   */
  replay(sessionId: string): Promise<readonly SessionEvent[]>;

  /**
   * 读取受信历史，不广播。离线读取可能完成中断的回滚，公开展示请用 sessionView。
   * @param sessionId 目标会话。
   * @returns 会话事件（按时间顺序）。
   */
  eventsOf(sessionId: string): Promise<readonly SessionEvent[]>;

  /** 不触发执行的公开快照，含待办和恢复状态。 */
  sessionView?(sessionId: string): Promise<import('./sessionView.ts').SessionView>;

  /**
   * 取消在跑回合（取消令牌按会话隔离）。
   * @param reason 取消原因（缺省 `'user'`）。
   * @param sessionId 目标会话；缺省取消全部在跑会话（服务端/协议桥应显式传，避免并发回合误伤）。
   */
  cancelCurrentRun(reason?: AgentCancelReason, sessionId?: string): void;
}
