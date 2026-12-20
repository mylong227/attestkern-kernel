import { Shape } from '../../foundation/shape/shape.ts';
import { InterruptedToolCalls } from './interruptedToolCalls.ts';
import { ToolTargets } from './toolTargets.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import type { ApprovalPort } from '../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { ResumeAction } from '../../contracts/ports/runtime/agent/resumeAction.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { ToolCallPairs } from './toolCallPairs.ts';
import { PendingRequestFactory } from './pendingRequestFactory.ts';

/** 挂起现场复核与确定性恢复落账；新调用由回合工具执行器执行。 */
export class ResumeCommandResolver {
  // 纯静态类：禁止实例化。
  /* v8 ignore next */
  private constructor() {}

  /** 还原原始工具名与参数。@param events 事件流。@param requestId 挂起调用。@returns 原始调用。 */
  public static originalCallOf(
    events: readonly SessionEvent[],
    requestId: string,
  ): { readonly name: string; readonly args: Record<string, unknown> } | undefined {
    for (const event of events) {
      if (event.type !== 'tool_call') continue;
      const payload = event.payload;
      if (!Shape.objectOf({ callId: Shape.literal(requestId) })(payload)) continue;
      const valid = Shape.objectOf({ callId: Shape.isString, name: Shape.isString, args: Shape.isObject });
      if (!valid(payload)) return undefined;
      return { name: payload.name, args: payload.args };
    }
    return undefined;
  }

  /** 恢复命令先复核 digest，再关闭原调用并安排新调用；complete 仅同步 UI。@returns 动作摘要。 */
  public static async apply(
    recorder: {
      toolResult: (callId: string, ok: boolean, output?: string, error?: string) => unknown;
      toolCall: (callId: string, name: string, args: Record<string, unknown>) => unknown;
    },
    approvals: ApprovalPort | undefined,
    events: readonly SessionEvent[],
    command: ResumeCommand & { readonly kind?: import('../../contracts/ports/runtime/agent/pendingRequestKind.ts').PendingRequestKind },
    digestOfPending: string,
  ): Promise<{ readonly action: ResumeAction; readonly newCallId?: string }> {
    const original = ResumeCommandResolver.originalCallOf(events, command.requestId);
    if (original === undefined) {
      throw new AttestError(ErrorCode.RESUME_INVALID, `挂起现场缺原始 tool_call（requestId=${command.requestId}）`);
    }
    // D2 修复：以现场 args 重算摘要并比对（挂起事件里的 digest 是挂起时刻的 args 指纹）。
    const digestNow = PendingRequestFactory.digestOf(original.args);
    if (digestNow !== digestOfPending) {
      throw new AttestError(
        ErrorCode.RESUME_INVALID,
        `挂起现场已漂移（payloadDigest 不符，requestId=${command.requestId}）：拒绝恢复`,
      );
    }
    // 注入审批端口的最终裁决（实现 complete? 的宿主 UI 摘除挂起项；未实现静默跳过）。
    const request: ApprovalRequest = {
        sessionId: events[0]?.sessionId ?? '',
        callId: command.requestId,
        toolName: original.name,
        target: ToolTargets.of({ id: command.requestId, name: original.name, arguments: original.args }).join(', '),
        args: original.args,
      };
    approvals?.discard?.(request);
    await approvals?.complete?.(request, command.action === 'approve' ? 'allow' : 'deny', command.resumeToken);
    if (command.action === 'approve') {
      // 关闭原挂起调用，新调用由完整门禁链执行并配对。
      const newCallId = `${command.requestId}:resume`;
      recorder.toolResult(command.requestId, false, undefined, `挂起调用已由 ${newCallId} 接续执行`);
      recorder.toolCall(newCallId, original.name, original.args);
      return { action: 'approve', newCallId };
    }
    // deny / override：原调用补失败结果（明确拒绝原因）。
    recorder.toolResult(
      command.requestId,
      false,
      undefined,
      `挂起裁决：${command.action === 'deny' ? '用户拒绝该调用' : '用户否决原参数，将以调整后的参数重新执行'}`,
    );
    if (command.action === 'override') {
      if (command.overrideArgs === undefined || Object.keys(command.overrideArgs).length === 0) {
        throw new AttestError(ErrorCode.RESUME_INVALID, `override 缺 overrideArgs（requestId=${command.requestId}）`);
      }
      const newCallId = `${command.requestId}:override`;
      recorder.toolCall(newCallId, original.name, command.kind === 'question' || command.kind === 'task_input' ? original.args : { ...original.args, ...command.overrideArgs });
      return { action: 'override', newCallId };
    }
    return { action: 'deny' };
  }

  /** 生成恢复令牌。@returns 随机 hex 令牌。 */
  public static newToken(): string {
    return PendingRequestFactory.newResumeToken();
  }

  /** 校验命令归属。@param events 事件流。@param commands 恢复命令。 */
  public static assertAllKnown(events: readonly SessionEvent[], commands: readonly ResumeCommand[]): void {
    const known = new Set(
      ToolCallPairs.of(events).pending().map((call) => call.callId),
    );
    for (const pending of InterruptedToolCalls.suspendedRequestsOf(events)) known.add(pending.requestId);
    // 挂起项集合 = 最近 turn_interrupted 的 requestId 集合（可能与悬空集有交集）。
    for (const command of commands) {
      if (!known.has(command.requestId)) {
        throw new AttestError(ErrorCode.RESUME_INVALID, `requestId 无对应挂起项：${command.requestId}`);
      }
    }
  }

}
