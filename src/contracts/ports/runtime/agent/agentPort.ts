import type { FileAttachment, ImageContent } from '../../model/model.ts';
import type { AgentResult } from './agentResult.ts';
import type { SessionEvent } from '../event.ts';

/**
 * 回合取消原因（透传给取消令牌并随事件落盘）。
 * `'user'` = 用户主动中止；`'timeout'` = 超时熔断；`'shutdown'` = 进程退出；
 * `{ custom }` = 实现自定义原因（原样记录）。
 */
export type AgentCancelReason = 'user' | 'timeout' | 'shutdown' | { readonly custom: string };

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
   * 读取会话历史事件（**纯读**，不广播；在跑会话取内存流，否则落盘加载）。
   * @param sessionId 目标会话。
   * @returns 会话事件（按时间顺序）。
   */
  eventsOf(sessionId: string): Promise<readonly SessionEvent[]>;

  /**
   * 取消在跑回合（取消令牌按会话隔离）。
   * @param reason 取消原因（缺省 `'user'`）。
   * @param sessionId 目标会话；缺省取消全部在跑会话（服务端/协议桥应显式传，避免并发回合误伤）。
   */
  cancelCurrentRun(reason?: AgentCancelReason, sessionId?: string): void;
}
