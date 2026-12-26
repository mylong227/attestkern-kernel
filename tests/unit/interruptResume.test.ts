import { describe, expect, it } from 'vitest';
import { AttestError, ErrorCode, SilentEventPort } from '../../src/index.ts';
import type { SessionEvent, ApprovalPort, ApprovalRequest, ApprovalDecision } from '../../src/index.ts';
import { ApprovalSuspendedError } from '../../src/contracts/errors/approvalSuspendedError.ts';
import type { ResumeCommand } from '../../src/contracts/ports/runtime/agent/resumeCommand.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { EventFactory } from '../../src/kernel/composition/eventFactory.ts';
import { InterruptedToolCalls } from '../../src/kernel/core/interruptedToolCalls.ts';
import { PendingRequestFactory } from '../../src/kernel/core/pendingRequestFactory.ts';
import { ResumeCommandResolver } from '../../src/kernel/core/resumeCommandResolver.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { ToolCallPairs } from '../../src/kernel/core/toolCallPairs.ts';
import { SessionEventValidator } from '../../src/kernel/adapters/storage/sessionEventValidator.ts';

/** 内部事件配对、补录和命令校验。宿主经 SDK 恢复的行为由同名契约测试覆盖。 */
describe('interrupt/resume contract', () => {
  const sid = 'sess-r1';

  const pendingOf = (): ReturnType<typeof PendingRequestFactory.approval> =>
    PendingRequestFactory.approval({
      requestId: 'call-1',
      toolName: 'shell',
      target: 'rm -rf /tmp/x',
      args: { command: 'rm -rf /tmp/x' },
    });

  const interruptedEvent = (pending: ReturnType<typeof pendingOf>): SessionEvent =>
    new EventFactory().turnInterrupted(sid, [pending], 'approval-suspended');

  const resumedEvent = (command: ResumeCommand): SessionEvent =>
    new EventFactory().turnResumed(sid, command.requestId, command.action, command.overrideArgs);

  it('挂起项 digest 稳定、token 逐次唯一', () => {
    const a = pendingOf();
    const b = pendingOf();
    expect(a.payloadDigest).toBe(b.payloadDigest);
    expect(a.resumeToken).not.toBe(b.resumeToken);
    expect(a.kind).toBe('approval');
  });

  it('ApprovalSuspendedError 跨 realm 可识别（name 判定）', () => {
    const err = new ApprovalSuspendedError(pendingOf());
    expect(ApprovalSuspendedError.is(err)).toBe(true);
    expect(ApprovalSuspendedError.is({ name: 'ApprovalSuspendedError' })).toBe(true);
    expect(ApprovalSuspendedError.is(new Error('x'))).toBe(false);
    expect(err.code).toBe(ErrorCode.TURN_SUSPENDED);
  });

  it('新事件类型通过存档校验（fail-closed 不拒新类型）', () => {
    const pending = pendingOf();
    for (const event of [interruptedEvent(pending), resumedEvent({ requestId: pending.requestId, action: 'approve', resumeToken: pending.resumeToken })]) {
      expect(SessionEventValidator.isEvent(event)).toBe(true);
    }
  });

  it('turn_interrupted/turn_resumed 不参与 tool_call 配对（rollback 同型）', () => {
    const pending = pendingOf();
    const log: SessionEvent[] = [
      new EventFactory().turnInterrupted(sid, [pending], 'approval-suspended'),
      new EventFactory().turnResumed(sid, pending.requestId, 'deny'),
    ];
    const pairs = ToolCallPairs.of(log);
    expect(pairs.pending()).toHaveLength(0);
  });

  it('R4/p01-2：挂起项类型引用 PendingRequest，continuation 现场原样进事件并可读回', () => {
    // 契约曾内联 7 字段形状（恰好漏 continuation）：跨进程恢复只能靠实现「顺手透传」。
    const continuation = { requestState: 'sealed-state-xyz', taskId: 'task-42' };
    const pending = PendingRequestFactory.approval({
      requestId: 'call-mrtr',
      toolName: 'mcp_task',
      target: 'task',
      args: { taskId: 'task-42' },
      continuation,
    });
    const event = interruptedEvent(pending);
    const payload = event.payload as { pendingRequests?: readonly { continuation?: unknown }[] };
    expect(payload.pendingRequests?.[0]?.continuation).toEqual(continuation);

    // 跨进程路径：只从事件 payload 读回（suspendedRequestsOf 不接触内存对象）。
    const rebuilt = InterruptedToolCalls.suspendedRequestsOf([event]);
    expect(rebuilt).toHaveLength(1);
    expect(rebuilt[0]?.continuation).toEqual(continuation);
  });

  it('R4/p01-2：SessionRecorder 记录路径同样透传 continuation', () => {
    const continuation = { requestState: 'sealed-2' };
    const pending = PendingRequestFactory.approval({
      requestId: 'call-rec',
      toolName: 'ask_user',
      target: 'header',
      args: undefined,
      continuation,
    });
    const recorder = new SessionRecorder(
      new AppendOnlyEventLog(),
      new SilentEventPort(),
      sid,
    );
    const event = recorder.turnInterrupted([pending], 'question-suspended');
    const payload = event.payload as { pendingRequests?: readonly { continuation?: unknown }[] };
    expect(payload.pendingRequests?.[0]?.continuation).toEqual(continuation);
  });

  it('resumeSuspended 校验：伪造 token / 未知 requestId / override 缺参 / 非 override 带参 全拒', () => {
    const pending = pendingOf();
    const factory = PendingRequestFactory;
    const good: ResumeCommand = { requestId: pending.requestId, action: 'approve', resumeToken: pending.resumeToken };
    factory.assertResumeMatches(pending, good);
    expect(() =>
      factory.assertResumeMatches(pending, { ...good, resumeToken: 'forged' }),
    ).toThrow(AttestError);
    expect(() =>
      factory.assertResumeMatches(pending, { ...good, action: 'override' }),
    ).toThrow(AttestError);
    expect(() =>
      factory.assertResumeMatches(pending, {
        ...good,
        action: 'override',
        overrideArgs: { command: 'ls' },
      }),
    ).not.toThrow();
    expect(() =>
      factory.assertResumeMatches(pending, { ...good, overrideArgs: { command: 'ls' } }),
    ).toThrow(AttestError);
  });

  it('digestOf 的 args 缺省与键序无关（?? {} / ?? null 双分支）', () => {
    expect(PendingRequestFactory.digestOf(undefined)).toBe(PendingRequestFactory.digestOf({}));
    expect(PendingRequestFactory.digestOf({ b: 1, a: undefined })).toBe(
      PendingRequestFactory.digestOf({ a: undefined, b: 1 }),
    );
    expect(PendingRequestFactory.digestOf({ b: 1, a: 2 })).toBe(
      PendingRequestFactory.digestOf({ a: 2, b: 1 }),
    );
  });

  it('question/task_input 拒绝 approve，接受带答案的 override 与 deny；错误 requestId 拒绝', () => {
    for (const kind of ['question', 'task_input'] as const) {
      const pending = { ...pendingOf(), kind };
      const command: ResumeCommand = { requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'approve' };
      expect(() => PendingRequestFactory.assertResumeMatches(pending, command)).toThrowError(expect.objectContaining({ code: 'RESUME_INVALID' }));
      expect(() => PendingRequestFactory.assertResumeMatches(pending, { ...command, action: 'deny' })).not.toThrow();
      expect(() => PendingRequestFactory.assertResumeMatches(pending, { ...command, action: 'override', overrideArgs: { answer: 'yes' } })).not.toThrow();
      expect(() => PendingRequestFactory.assertResumeMatches(pending, { ...command, action: 'deny', requestId: 'wrong' })).toThrowError(expect.objectContaining({ code: 'RESUME_INVALID' }));
    }
  });

  it('悬空补录排除挂起 callId；恢复后的 deny 正常补录', () => {
    const pending = pendingOf();
    const toolCall = new EventFactory().toolCall(sid, 'call-1', 'shell', { command: 'x' });
    const interrupted = interruptedEvent(pending);
    const events = [toolCall, interrupted];
    // 挂起中的 call-1 排除补录
    const excluded = new Set([pending.requestId]);
    const recorder: { results: { callId: string; ok: boolean }[]; toolResult: (callId: string, ok: boolean) => void } = {
      results: [],
      toolResult(callId, ok) {
        this.results.push({ callId, ok });
      },
    };
    const recorded = InterruptedToolCalls.recordInto(recorder, events, undefined, excluded);
    expect(recorded).toBe(0);
    // resume 命令消费了挂起项后不再排除（deny 落失败结果由宿主/内核闭环）
    const resumed = new Set<string>();
    expect(InterruptedToolCalls.recordInto(recorder, events, undefined, resumed)).toBe(1);
    expect(recorder.results[0]).toEqual({ callId: 'call-1', ok: false });
  });

  it('suspendedRequestsOf 取最近一条 turn_interrupted', () => {
    const first = pendingOf();
    const second = pendingOf();
    const log: SessionEvent[] = [
      interruptedEvent(first),
      interruptedEvent(second),
    ];
    const pending = InterruptedToolCalls.suspendedRequestsOf(log);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.requestId).toBe(second.requestId);
  });

  it('R3-U2 契约变更：挂起账本按 requestId 合并（同 id 覆盖、不同 id 保留）', () => {
    const first = pendingOf();
    const other = PendingRequestFactory.approval({
      requestId: 'call-2',
      toolName: 'write_file',
      target: 'src/a.ts',
      args: { path: 'src/a.ts' },
    });
    // 两个不同 requestId 先后挂起：旧实现 last-write-wins 会让 first 静默消失。
    const legacy = InterruptedToolCalls.suspendedRequestsOf([
      { ...interruptedEvent(first), payload: { pendingRequests: 'invalid' } },
      { ...interruptedEvent(first), payload: { pendingRequests: [{ requestId: 'old', resumeToken: 'token' }] } },
      new EventFactory().turnResumed(sid, 'unrelated', 'deny'),
    ]);
    expect(legacy).toEqual([{ requestId: 'old', resumeToken: 'token', kind: 'approval', payloadDigest: '' }]);
    const merged = InterruptedToolCalls.suspendedRequestsOf([
      interruptedEvent(first),
      interruptedEvent(other),
    ]);
    expect(merged.map((entry) => entry.requestId)).toEqual(['call-1', 'call-2']);

    // 同 requestId 再次登记 ⇒ 现场以最新为准（原地覆盖，不重复追加）。
    const replaced = InterruptedToolCalls.suspendedRequestsOf([
      interruptedEvent(first),
      interruptedEvent(pendingOf()),
    ]);
    expect(replaced).toHaveLength(1);
    expect(replaced[0]?.requestId).toBe('call-1');
    expect(replaced[0]?.resumeToken).not.toBe(first.resumeToken);

    // turn_resumed 消费后，后续不同 id 的挂起仍保留。
    const afterResume = InterruptedToolCalls.suspendedRequestsOf([
      interruptedEvent(first),
      interruptedEvent(other),
      new EventFactory().turnResumed(sid, 'call-1', 'deny'),
    ]);
    expect(afterResume.map((entry) => entry.requestId)).toEqual(['call-2']);
  });

  /** 记录 complete? 注入的假审批端口（其余成员按需抛错）。 */
  const recordingApprovals = (completed: { request: ApprovalRequest; decision: ApprovalDecision; token: string }[]): ApprovalPort => ({
    name: 'recording',
    decide: () => Promise.resolve('deny' as ApprovalDecision),
    complete: (request, decision, resumeToken) => {
      completed.push({ request, decision, token: resumeToken });
      return Promise.resolve();
    },
  });

  /** 事件流：原始 tool_call + turn_interrupted（与挂起现场同 digest）。 */
  const suspendedScene = (): { events: SessionEvent[]; pending: ReturnType<typeof pendingOf> } => {
    const pending = pendingOf();
    const call = new EventFactory().toolCall(sid, pending.requestId, 'shell', { command: 'rm -rf /tmp/x' });
    return { events: [call, interruptedEvent(pending)], pending };
  };

  it('恢复命令只接受尚未配对的调用或已挂起的请求', () => {
    const { events, pending } = suspendedScene();
    const command = { requestId: pending.requestId, action: 'approve', resumeToken: ResumeCommandResolver.newToken() } as const;
    expect(command.resumeToken).toMatch(/^[a-f0-9]+$/u);
    expect(() => ResumeCommandResolver.assertAllKnown(events.slice(0, 1), [command])).not.toThrow();
    expect(() => ResumeCommandResolver.assertAllKnown(events.slice(1), [command])).not.toThrow();
    expect(() => ResumeCommandResolver.assertAllKnown([], [command])).toThrow(/无对应挂起项/u);
  });

  it('Resolver.apply approve：digest 复核通过、新 tool_call（:resume 后缀）、complete 注入 allow', async () => {
    const { events, pending } = suspendedScene();
    const completed: { request: ApprovalRequest; decision: ApprovalDecision; token: string }[] = [];
    const recorded: { kind: 'call' | 'result'; callId: string; name?: string; args?: Record<string, unknown>; ok?: boolean }[] = [];
    const recorder = {
      toolCall: (callId: string, name: string, args: Record<string, unknown>) => {
        recorded.push({ kind: 'call', callId, name, args });
      },
      toolResult: (callId: string, ok: boolean) => {
        recorded.push({ kind: 'result', callId, ok });
      },
    };
    const outcome = await ResumeCommandResolver.apply(
      recorder,
      recordingApprovals(completed),
      events,
      { requestId: pending.requestId, action: 'approve', resumeToken: pending.resumeToken },
      pending.payloadDigest,
    );
    expect(outcome).toEqual({ action: 'approve', newCallId: `${pending.requestId}:resume` });
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ kind: 'result', callId: pending.requestId, ok: false });
    expect(recorded[1]).toMatchObject({
      kind: 'call',
      callId: `${pending.requestId}:resume`,
      name: 'shell',
      args: { command: 'rm -rf /tmp/x' },
    });
    expect(completed).toHaveLength(1);
    expect(completed[0]?.decision).toBe('allow');
    expect(completed[0]?.token).toBe(pending.resumeToken);
    expect(completed[0]?.request.callId).toBe(pending.requestId);
  });

  it('Resolver.apply deny：补失败 tool_result、complete 注入 deny、无新 tool_call', async () => {
    const { events, pending } = suspendedScene();
    const completed: { decision: ApprovalDecision; token: string }[] = [];
    const recorded: { kind: 'call' | 'result'; callId: string; ok?: boolean; error?: string }[] = [];
    const recorder = {
      toolCall: (callId: string, _name: string, _args: Record<string, unknown>) => {
        recorded.push({ kind: 'call', callId });
      },
      toolResult: (callId: string, ok: boolean, _output?: string, error?: string) => {
        recorded.push(
          error === undefined
            ? { kind: 'result', callId, ok }
            : { kind: 'result', callId, ok, error },
        );
      },
    };
    const outcome = await ResumeCommandResolver.apply(
      recorder,
      recordingApprovals(completed as never),
      events,
      { requestId: pending.requestId, action: 'deny', resumeToken: pending.resumeToken },
      pending.payloadDigest,
    );
    expect(outcome).toEqual({ action: 'deny' });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ kind: 'result', callId: pending.requestId, ok: false });
    expect(String(recorded[0]?.error)).toContain('用户拒绝');
    expect(completed[0]?.decision).toBe('deny');
  });

  it('Resolver.apply override：原调用补失败结果 + 新 tool_call 合并 overrideArgs', async () => {
    const { events, pending } = suspendedScene();
    const recorded: { kind: 'call' | 'result'; callId: string; args?: Record<string, unknown>; ok?: boolean }[] = [];
    const recorder = {
      toolCall: (callId: string, _name: string, args: Record<string, unknown>) => {
        recorded.push({ kind: 'call', callId, args });
      },
      toolResult: (callId: string, ok: boolean) => {
        recorded.push({ kind: 'result', callId, ok });
      },
    };
    const outcome = await ResumeCommandResolver.apply(
      recorder,
      undefined,
      events,
      { requestId: pending.requestId, action: 'override', overrideArgs: { command: 'ls /tmp' }, resumeToken: pending.resumeToken },
      pending.payloadDigest,
    );
    expect(outcome).toEqual({ action: 'override', newCallId: `${pending.requestId}:override` });
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ kind: 'result', callId: pending.requestId, ok: false });
    expect(recorded[1]).toMatchObject({
      kind: 'call',
      callId: `${pending.requestId}:override`,
      args: { command: 'ls /tmp' },
    });
  });

  it('Resolver.apply digest 漂移 fail-closed（RESUME_INVALID）', async () => {
    const { events, pending } = suspendedScene();
    await expect(
      ResumeCommandResolver.apply(
        { toolCall: () => undefined, toolResult: () => undefined },
        undefined,
        events,
        { requestId: pending.requestId, action: 'approve', resumeToken: pending.resumeToken },
        'deadbeef',
      ),
    ).rejects.toThrow(AttestError);
  });

  it('Resolver.apply 原始 tool_call 缺失 fail-closed', async () => {
    const pending = pendingOf();
    await expect(
      ResumeCommandResolver.apply(
        { toolCall: () => undefined, toolResult: () => undefined },
        undefined,
        [interruptedEvent(pending)],
        { requestId: pending.requestId, action: 'approve', resumeToken: pending.resumeToken },
        pending.payloadDigest,
      ),
    ).rejects.toThrow(/缺原始 tool_call/u);
  });

  it('Resolver.apply override 缺 overrideArgs fail-closed', async () => {
    const { events, pending } = suspendedScene();
    await expect(
      ResumeCommandResolver.apply(
        { toolCall: () => undefined, toolResult: () => undefined },
        undefined,
        events,
        { requestId: pending.requestId, action: 'override', resumeToken: pending.resumeToken },
        pending.payloadDigest,
      ),
    ).rejects.toThrow(/override 缺 overrideArgs/u);
  });

  it('Resolver.apply 无 complete? 的端口降级为纯落账（不抛）', async () => {
    const { events, pending } = suspendedScene();
    const bareApprovals: ApprovalPort = {
      name: 'bare',
      decide: () => Promise.resolve('deny' as ApprovalDecision),
    };
    const outcome = await ResumeCommandResolver.apply(
      { toolCall: () => undefined, toolResult: () => undefined },
      bareApprovals,
      events,
      { requestId: pending.requestId, action: 'approve', resumeToken: pending.resumeToken },
      pending.payloadDigest,
    );
    expect(outcome.action).toBe('approve');
  });
});
