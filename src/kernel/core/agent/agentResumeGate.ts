import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import type { ResumeCommand } from '../../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { PendingRequestKind } from '../../../contracts/ports/runtime/agent/pendingRequestKind.ts';
import type { PendingRequest } from '../../../contracts/ports/runtime/agent/pendingRequest.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import { ResumeCommandResolver } from '../resumeCommandResolver.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { InterruptedToolCalls } from '../interruptedToolCalls.ts';
import { RunManifestBuilder } from '../runManifestBuilder.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { PendingRequestFactory } from '../pendingRequestFactory.ts';
import { AsyncLocalStorage } from 'node:async_hooks';

/** 恢复入口校验与回合隔离：命令经参数传递，临时授权绑定异步上下文，不使用进程共享队列。 */
export class AgentResumeGate {
  // 纯静态类：禁止实例化。
  /* v8 ignore next */
  private constructor() {}

  /** 待落流的恢复命令（continueSession 开场时按序消费并落 turn_resumed 事件）。 */
  private static readonly scope = new AsyncLocalStorage<{ sessionId: string; calls: ToolCall[]; approvals: Set<string>; responses: Map<string, { readonly answers: unknown; readonly token: string }>; continuations: Map<string, ResumeCommand & Pick<PendingRequest, 'continuation'>> }>();
  private static readonly tools = new AsyncLocalStorage<{ call: ToolCall; sessionId: string; resume?: ResumeCommand & Pick<PendingRequest, 'continuation'> }>();

  /** 绑定当前实际工具调用，协议挂起使用同一 callId、会话与已认证恢复现场。 */
  public static withTool<T>(call: ToolCall, sessionId: string, body: () => Promise<T>): Promise<T> {
    const scope = AgentResumeGate.scope.getStore();
    const resume = scope?.sessionId === sessionId ? scope.continuations.get(call.id) : undefined;
    if (resume !== undefined) scope?.continuations.delete(call.id);
    return AgentResumeGate.tools.run({ call, sessionId, ...(resume === undefined ? {} : { resume }) }, body);
  }

  /** 读取当前工具的协议续跑现场；普通客户端调用没有该权限。 */
  public static currentTool(): { call: ToolCall; sessionId: string; resume?: ResumeCommand & Pick<PendingRequest, 'continuation'> } | undefined {
    return AgentResumeGate.tools.getStore();
  }

  /** 在当前异步回合内绑定一次性审批，隔离 Agent 与会话。 */
  public static run<T>(sessionId: string, commands: readonly (ResumeCommand & { readonly kind?: PendingRequestKind; readonly continuation?: PendingRequest['continuation'] })[], body: () => Promise<T>): Promise<T> {
    const responses = new Map(commands.filter((c) => c.kind === 'question' && c.action === 'override').map((c) => [`${c.requestId}:override`, { answers: c.overrideArgs?.['answers'], token: c.resumeToken }]));
    const continuations = new Map(commands.filter((c) => c.continuation !== undefined && c.action !== 'deny').map((c) => [`${c.requestId}:${c.action === 'approve' ? 'resume' : 'override'}`, c]));
    return AgentResumeGate.scope.run({ sessionId, calls: [], responses, continuations, approvals: new Set(commands.filter((c) => c.action === 'approve').map((c) => `${c.requestId}:resume:${c.kind ?? 'approval'}`)) }, body);
  }

  /** 待执行恢复调用只属于当前异步上下文。 */
  public static schedule(call: import('../../../contracts/ports/tool/tool/toolCall.ts').ToolCall): void {
    const scope = AgentResumeGate.scope.getStore();
    if (scope === undefined) throw new AttestError(ErrorCode.RESUME_INVALID, '恢复调用缺少会话上下文');
    scope.calls.push(call);
  }

  /** 本回合取走已验证调用，随后仍经完整执行器。 */
  public static takeCalls(sessionId: string): readonly import('../../../contracts/ports/tool/tool/toolCall.ts').ToolCall[] {
    const scope = AgentResumeGate.scope.getStore();
    return scope?.sessionId === sessionId ? scope.calls.splice(0) : [];
  }

  /** 仅宿主已鉴权的提问恢复可提供答案；模型参数没有这个权限。 */
  public static takeResponse(sessionId: string, callId: string): { readonly answers: unknown; readonly token: string } | undefined {
    const scope = AgentResumeGate.scope.getStore();
    if (scope?.sessionId !== sessionId) return undefined;
    const response = scope.responses.get(callId);
    scope.responses.delete(callId);
    return response;
  }

  /** 只消费当前会话、当前恢复调用的一次审批；其它门禁仍照常执行。 */
  public static takeApproval(sessionId: string, callId: string, kind: PendingRequestKind = 'approval'): boolean {
    const scope = AgentResumeGate.scope.getStore();
    return scope?.sessionId === sessionId && scope.approvals.delete(`${callId}:${kind}`);
  }

  /** 按挂起时点核对版本，不能误用接续时刚追加的策略或中间回合的快照。 */
  public static assertPolicy(
    events: readonly SessionEvent[], commands: readonly ResumeCommand[],
    current: { readonly hash: string; readonly managed: boolean },
  ): void {
    const approved = new Set(commands.filter(command => command.action === 'approve').map(command => command.requestId));
    if (!approved.size) return;
    for (let index = events.length - 1; index >= 0 && approved.size; index--) {
      const event = events[index]!;
      if (event.type !== 'turn_interrupted' || !Shape.isObject(event.payload)) continue;
      const pending = event.payload.pendingRequests;
      if (!Shape.isArray(pending)) continue;
      for (const item of pending) {
        if (!Shape.isObject(item) || !Shape.isString(item.requestId) || !approved.delete(item.requestId)) continue;
        const previous = RunManifestBuilder.previousPolicy(events.slice(0, index));
        if (previous !== current.hash && (previous !== undefined || current.managed)) {
          throw new AttestError(ErrorCode.RESUME_INVALID, '挂起时的授权策略已变化，请拒绝原调用并重新申请');
        }
      }
    }
    if (approved.size) throw new AttestError(ErrorCode.RESUME_INVALID, '挂起审批缺少策略关联');
  }

  /** 原子校验命令归属、token、digest、有效期与重复项。@returns 带来源类别的命令快照。 */
  public static async admit(
    eventsOf: (sessionId: string) => Promise<readonly SessionEvent[]>,
    sessionId: string,
    commands: readonly ResumeCommand[],
    nowMs: number = Date.now(),
  ): Promise<readonly (ResumeCommand & { readonly kind?: PendingRequestKind; readonly continuation?: PendingRequest['continuation'] })[]> {
    const events = await eventsOf(sessionId);
    const suspended = InterruptedToolCalls.suspendedRequestsOf(events);
    const byId = new Map(
      suspended.map((entry) => [entry.requestId, entry]),
    );
    // 命令先全部校验，再一次性登记——校验失败不会留下半套待落命令。
    const seen = new Set<string>();
    const results: (ResumeCommand & { readonly kind?: PendingRequestKind; readonly continuation?: PendingRequest['continuation'] })[] = [];
    for (const command of commands) {
      if (seen.has(command.requestId)) throw new AttestError(ErrorCode.RESUME_INVALID, `重复恢复命令：${command.requestId}`);
      seen.add(command.requestId);
      const pending = byId.get(command.requestId);
      if (pending === undefined) {
        throw new AttestError(ErrorCode.RESUME_INVALID, `requestId 无对应挂起项：${command.requestId}`);
      }
      const original = ResumeCommandResolver.originalCallOf(events, command.requestId);
      if (original === undefined || PendingRequestFactory.digestOf(original.args) !== pending.payloadDigest) {
        throw new AttestError(ErrorCode.RESUME_INVALID, `挂起现场已漂移：${command.requestId}`);
      }
      // SA-02 审批过期：有效期由挂起方持久化，逾期决定一律拒绝——授权语境已不可信，
      // 必须作为新动作重新审批，不能拿过期答复续跑。
      if (pending.expiresAtMs !== undefined && nowMs > pending.expiresAtMs) {
        throw new AttestError(ErrorCode.RESUME_INVALID, `挂起审批已过期（requestId=${command.requestId}，有效期=${new Date(pending.expiresAtMs).toISOString()}）：请作为新动作重新审批`);
      }
      PendingRequestFactory.assertResumeMatches(pending, command);
      // 提取器已把 kind 归一化（缺省 approval），此处恒有值；continuation 仅在挂起现场携带时透传。
      results.push({
        ...command,
        kind: pending.kind,
        ...(pending.continuation === undefined ? {} : { continuation: pending.continuation }),
      });
    }
    // 多挂起必须一次性全部裁决：只恢复其中一部分时，未裁决调用的 tool_call 会留在
    // 事件流里没有配对 tool_result，下一轮投影出的 assistant(tool_calls) 会被厂商 400。
    if (seen.size !== byId.size) {
      const missing = [...byId.keys()].filter((id) => !seen.has(id));
      throw new AttestError(
        ErrorCode.RESUME_INVALID,
        `仍有挂起项未裁决：${missing.join(', ')}；多挂起必须一次性提供全部恢复命令` +
          `（否则未裁决调用会留下无配对的 tool_call）`,
      );
    }
    return results;
  }
}
