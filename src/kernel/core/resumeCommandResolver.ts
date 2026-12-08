import { randomBytes } from 'node:crypto';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';
import type { ApprovalPort, ApprovalRequest } from '../../contracts/ports/runtime/approval.ts';
import type { ResumeCommand, ResumeAction } from '../../contracts/ports/runtime/agent.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import { ToolCallPairs } from './toolCallPairs.ts';
import { PendingRequestFactory } from './pendingRequestFactory.ts';

/**
 * 挂起现场的还原与恢复命令的确定性执行（R1 单一实现）。
 *
 * 职责：从事件流还原挂起现场的完整信息（原始 tool_call 的 name/args/前序审批请求），
 * 并把 `ResumeCommand` 的 approve/deny/override 三种裁决**确定性地落到事件流**：
 * - `approve`：以原 callId 补录 `ok:false`→重执行不安全；正确形态是**以同 args 重新
 *   走门禁链构造新 tool_call**（新 callId = 原 callId 加 `:resume` 后缀），审批端口
 *   实现 `complete?` 时同步注入裁决（供 ask-user 类 UI 摘除挂起项）；
 * - `deny`：补录失败 `tool_result`（模型看到明确拒绝原因）；
 * - `override`：同 deny 原调用，再以 overrideArgs 构造**新 tool_call**（走完整门禁链，
 *   不留旁路）。
 *
 * 本类不做门禁裁决本身（那由恢复后续跑的 TurnRunner 步进自然经过 ToolGate），
 * 只负责「挂起现场 → 可执行的后续动作」的确定性落账，消除「模型自觉重试」的歧义。
 */
export class ResumeCommandResolver {
  // 纯静态类：禁止实例化。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 从事件流还原最近挂起现场的原始工具调用（name/args）。
   * @param events 完整历史事件。
   * @param requestId 挂起请求 id（即原 tool_call id）。
   * @returns 原始调用（找不到或形状非法时 undefined）。
   */
  public static originalCallOf(
    events: readonly SessionEvent[],
    requestId: string,
  ): { readonly name: string; readonly args: Record<string, unknown> } | undefined {
    for (const event of events) {
      if (event.type !== 'tool_call') continue;
      const payload = event.payload as { callId?: unknown; name?: unknown; args?: unknown };
      if (payload.callId !== requestId) continue;
      if (typeof payload.name !== 'string' || typeof payload.args !== 'object' ||
          payload.args === null || Array.isArray(payload.args)) {
        return undefined;
      }
      return { name: payload.name, args: payload.args as Record<string, unknown> };
    }
    return undefined;
  }

  /**
   * 恢复一条挂起命令：校验 + 确定性落账（结果事件 / 新 tool_call）。
   *
   * digest 校验（D2）：用事件流里的原始 tool_call args 重算摘要，与挂起项登记的
   * payloadDigest 比对——不一致即「挂起现场已漂移」（如回滚过、或 resume 了错误会话），
   * fail-closed 拒绝。
   *
   * @param recorder 窄接口（补录结果与构造新调用，避免 core 内部类型环）。
   * @param approvals 审批端口（实现 complete? 时同步注入裁决；未实现静默跳过）。
   * @param events 完整历史事件。
   * @param command 恢复命令（已过 resumeToken 校验）。
   * @param digestOfPending 挂起项登记的 payloadDigest。
   * @returns 实际落账动作摘要（审计/测试用）。
   * @throws OmniError(RESUME_INVALID) digest 不符、原始调用缺失或 override 缺参数。
   */
  public static async apply(
    recorder: {
      toolResult: (callId: string, ok: boolean, output?: string, error?: string) => unknown;
      toolCall: (callId: string, name: string, args: Record<string, unknown>) => unknown;
    },
    approvals: ApprovalPort | undefined,
    events: readonly SessionEvent[],
    command: ResumeCommand,
    digestOfPending: string,
  ): Promise<{ readonly action: ResumeAction; readonly newCallId?: string }> {
    const original = ResumeCommandResolver.originalCallOf(events, command.requestId);
    if (original === undefined) {
      throw new OmniError(ErrorCode.RESUME_INVALID, `挂起现场缺原始 tool_call（requestId=${command.requestId}）`);
    }
    // D2 修复：以现场 args 重算摘要并比对（挂起事件里的 digest 是挂起时刻的 args 指纹）。
    const digestNow = PendingRequestFactory.digestOf(original.args);
    if (digestNow !== digestOfPending) {
      throw new OmniError(
        ErrorCode.RESUME_INVALID,
        `挂起现场已漂移（payloadDigest 不符，requestId=${command.requestId}）：拒绝恢复`,
      );
    }
    // 注入审批端口的最终裁决（实现 complete? 的宿主 UI 摘除挂起项；未实现静默跳过）。
    if (approvals?.complete !== undefined) {
      const request: ApprovalRequest = {
        sessionId: events[0]?.sessionId ?? '',
        callId: command.requestId,
        toolName: original.name,
        target: command.requestId,
        args: original.args,
        ...(command.action === 'override' ? { args: command.overrideArgs as Record<string, unknown> } : {}),
      };
      await approvals.complete(request, command.action === 'approve' ? 'allow' : 'deny', command.resumeToken);
    }
    if (command.action === 'approve') {
      // approve = 放行原调用：以**同 args 的新 callId** 重构造 tool_call（原调用保持悬空→
      // 由 ToolCallPairs 的重复调用聚合语义闭环），走完整门禁链执行——确定性，不依赖模型自觉。
      const newCallId = `${command.requestId}:resume`;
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
        throw new OmniError(ErrorCode.RESUME_INVALID, `override 缺 overrideArgs（requestId=${command.requestId}）`);
      }
      const newCallId = `${command.requestId}:override`;
      recorder.toolCall(newCallId, original.name, { ...original.args, ...command.overrideArgs });
      return { action: 'override', newCallId };
    }
    return { action: 'deny' };
  }

  /**
   * 生成挂起项的 resumeToken（转发 PendingRequestFactory，保持单一实现）。
   * @returns hex 令牌。
   */
  public static newToken(): string {
    return randomBytes(16).toString('hex');
  }

  /**
   * 校验恢复命令集合与最近挂起项一一对应（无孤儿命令）。
   * @param events 完整历史事件。
   * @param commands 宿主提交的恢复命令。
   * @throws OmniError(RESUME_INVALID) 任一 requestId 无对应挂起项。
   */
  public static assertAllKnown(events: readonly SessionEvent[], commands: readonly ResumeCommand[]): void {
    const known = new Set(
      ToolCallPairs.of(events).pending().map((call) => call.callId),
    );
    // 挂起项集合 = 最近 turn_interrupted 的 requestId 集合（可能与悬空集有交集）。
    for (const command of commands) {
      if (!known.has(command.requestId) && !ResumeCommandResolver.inSuspended(events, command.requestId)) {
        throw new OmniError(ErrorCode.RESUME_INVALID, `requestId 无对应挂起项：${command.requestId}`);
      }
    }
  }

  /** requestId 是否登记在最近一条 turn_interrupted 里。 */
  private static inSuspended(events: readonly SessionEvent[], requestId: string): boolean {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!;
      if (event.type !== 'turn_interrupted') continue;
      const raw = (event.payload as { pendingRequests?: unknown } | undefined)?.pendingRequests;
      if (!Array.isArray(raw)) return false;
      return raw.some((entry) =>
        typeof entry === 'object' && entry !== null &&
        (entry as Record<string, unknown>)['requestId'] === requestId);
    }
    return false;
  }
}
