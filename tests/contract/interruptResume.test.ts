import { describe, expect, it } from 'vitest';
import { PendingRequestFactory } from '../../src/kernel/core/pendingRequestFactory.js';
import { ApprovalSuspendedError } from '../../src/kernel/core/approvalSuspendedError.js';
import { InterruptedToolCalls } from '../../src/kernel/core/interruptedToolCalls.js';
import { EventFactory } from '../../src/kernel/core/eventFactory.js';
import { ToolCallPairs } from '../../src/kernel/core/toolCallPairs.js';
import { SessionEventValidator } from '../../src/kernel/util/sessionEventValidator.js';
import { ErrorCode, OmniError } from '../../src/contracts/errors/omniError.js';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event.js';
import type { ResumeCommand } from '../../src/contracts/ports/runtime/agent.js';
import type { Id } from '../../src/kernel/util/id.js';

/** R1 挂起/恢复契约：事件类型、配对排除、补录排除、恢复校验。 */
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

  it('resumeSuspended 校验：伪造 token / 未知 requestId / override 缺参 / 非 override 带参 全拒', () => {
    const pending = pendingOf();
    const factory = PendingRequestFactory;
    const good: ResumeCommand = { requestId: pending.requestId, action: 'approve', resumeToken: pending.resumeToken };
    factory.assertResumeMatches(pending, good);
    expect(() =>
      factory.assertResumeMatches(pending, { ...good, resumeToken: 'forged' }),
    ).toThrow(OmniError);
    expect(() =>
      factory.assertResumeMatches(pending, { ...good, action: 'override' }),
    ).toThrow(OmniError);
    expect(() =>
      factory.assertResumeMatches(pending, {
        ...good,
        action: 'override',
        overrideArgs: { command: 'ls' },
      }),
    ).not.toThrow();
    expect(() =>
      factory.assertResumeMatches(pending, { ...good, overrideArgs: { command: 'ls' } }),
    ).toThrow(OmniError);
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
});
