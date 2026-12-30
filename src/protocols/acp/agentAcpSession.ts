import { WorkflowCompletion } from '../../foundation/workflowCompletion.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AgentPort } from '../../contracts/ports/runtime/agent/agentPort.ts';
import { SessionView } from '../../contracts/ports/runtime/agent/sessionView.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { AcpRunResult } from "./agentAcpSession/acpRunResult.ts";
export type { AcpRunResult } from "./agentAcpSession/acpRunResult.ts";
export type { AcpSessionFactory } from "./agentAcpSession/acpSessionFactory.ts";
export type { AcpSessionOptions } from "./agentAcpSession/acpSessionOptions.ts";
export type { AcpSessionRuntime } from "./agentAcpSession/acpSessionRuntime.ts";

import type { AcpSessionRuntime } from "./agentAcpSession/acpSessionRuntime.ts";

/**
 * 基于现有 Agent 运行时的 ACP 会话：首轮 `runTask(sessionId)`，后续 `resume(sessionId)`。
 *
 * 会话 id 直接复用 ACP 的 sessionId（不另造映射表）——这样事件流、存储归档、
 * 取消令牌三处天然指向同一个会话，避免「ACP 会话 A 取消到了 Agent 会话 B」。
 */
export class AgentAcpSession implements AcpSessionRuntime {
  /** 本会话是否已产生过回合（决定 runTask 还是 resume）。 */
  private started = false;
  private blocked?: AttestError;

  /**
   * @param agent 已装配的 Agent 端口实现（组合根/CLI 装配真实 Agent，测试注入替身）。
   * @param sessionId ACP 会话 id（同时作为 Agent 会话 id）。
   */
  public constructor(
    private readonly agent: AgentPort,
    public readonly sessionId: string,
  ) {}

  /**
   * 跑一轮提示：首轮新建会话，之后续跑同一会话。
   * @param prompt 用户文本。
   * @returns 本轮结果（含 aborted / truncated，供 stopReason 判定）。
   */
  public async run(prompt: string): Promise<AcpRunResult> {
    if (this.blocked) throw this.blocked;
    const result = this.started
      ? await this.agent.resume(this.sessionId, prompt)
      : await this.agent.runTask(prompt, undefined, undefined, this.sessionId);
    this.started = true;
    const reason = WorkflowCompletion.recoveryReason(result);
    if (reason) {
      this.blocked = new AttestError(result.persisted === false ? ErrorCode.TURN_NOT_SAVED : ErrorCode.TURN_SUSPENDED, reason);
      throw this.blocked;
    }
    const verificationState = WorkflowCompletion.stateOf(result);
    return {
      ...(verificationState === undefined ? {} : { verificationState }),
      ...(result.finalText !== undefined ? { finalText: result.finalText } : {}),
      steps: result.steps,
      aborted: result.aborted === true,
      truncated: result.truncated === true,
    };
  }

  /**
   * 读取历史事件（纯读，不广播），供 session/load 回放。
   * @returns 会话事件列表（不存在时为空数组）。
   */
  public async load(): Promise<readonly SessionEvent[]> {
    const view = await this.agent.sessionView?.(this.sessionId);
    if (view?.recovery === 'deferred') throw new AttestError(ErrorCode.CONFLICT, '会话恢复尚未完成');
    const events = view?.events ?? (await this.agent.eventsOf(this.sessionId)).map(SessionView.visible);
    if (events.length && this.blocked?.code === ErrorCode.TURN_NOT_SAVED) delete this.blocked;
    // 加载过的会话下一次 prompt 必须走 resume：否则 runTask 会把历史整段覆盖掉。
    this.started = true;
    return events;
  }

  /** 取消在跑回合（Agent 的取消令牌按 sessionId 隔离）。     * @returns 无返回值。
   */
  public cancel(): void {
    this.agent.cancelCurrentRun('user', this.sessionId);
  }
}
